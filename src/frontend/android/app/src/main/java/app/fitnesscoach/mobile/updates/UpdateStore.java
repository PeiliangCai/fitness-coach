package app.fitnesscoach.mobile.updates;

import android.util.Base64;
import android.util.Log;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.PublicKey;
import java.util.Properties;
import java.util.UUID;
import java.util.regex.Pattern;

final class UpdateStore {
    static final String TAG = "FitnessUpdates";
    private static final Pattern BUNDLE_ID = Pattern.compile("[1-9][0-9]{0,9}-[a-f0-9]{64}");
    private static final String TEMPORARY_PREFIX = "incoming-";
    private static final String PARTIAL_PREFIX = "web-download-";
    private static final String MANIFEST_FILE = "manifest.json";
    private static final int CHECKED_RELEASE_LIMIT = 2 * UpdateManifest.MAX_ENVELOPE_BYTES + 4 * UpdateMirror.MAX_URL_CHARS;

    record Site(UpdateManifest manifest, File directory) {
        int version() {
            return manifest.webVersion();
        }
    }

    private record State(Site active, Site previous, Site staged, int highestVersion, boolean inTrial, int failedVersion) {}

    private final File root;
    private final File index;
    private final File lastCheckedManifest;
    private final File lastCheckedRelease;
    private final PublicKey key;
    private final int nativeVersion;
    private final int builtinVersion;
    private final UpdateArchive.ApkAssetSource apkAssets;
    private State state;

    UpdateStore(File root, PublicKey key, int nativeVersion, int builtinVersion) throws IOException {
        this(root, key, nativeVersion, builtinVersion, null);
    }

    UpdateStore(File root, PublicKey key, int nativeVersion, int builtinVersion, UpdateArchive.ApkAssetSource apkAssets) throws IOException {
        if (!root.isDirectory() && !root.mkdirs()) throw new IOException("Unable to create local update storage");
        this.root = root;
        this.index = new File(root, "versions.properties");
        this.lastCheckedManifest = new File(root, "last-checked-manifest.json");
        this.lastCheckedRelease = new File(root, "last-checked-release.properties");
        this.key = key;
        this.nativeVersion = nativeVersion;
        this.builtinVersion = builtinVersion;
        this.apkAssets = apkAssets;
        state = restore();
    }

    synchronized Site active() {
        return state.active();
    }

    synchronized Site staged() {
        return state.staged();
    }

    synchronized int failedVersion() {
        return state.failedVersion();
    }

    synchronized boolean accepts(UpdateManifest manifest) {
        return !state.inTrial() && manifest.webVersion() > state.highestVersion() && manifest.fitsNative(nativeVersion);
    }

    UpdateRelease readLastCheckedRelease() {
        try {
            if (!lastCheckedRelease.isFile()) {
                return lastCheckedManifest.isFile() ? new UpdateRelease(readManifest(lastCheckedManifest), null, null) : null;
            }
            Properties values = new Properties();
            try (FileInputStream input = new FileInputStream(lastCheckedRelease)) {
                values.load(new ByteArrayInputStream(UpdateArchive.readBounded(input, CHECKED_RELEASE_LIMIT)));
            }
            byte[] envelope = Base64.decode(values.getProperty("manifest", ""), Base64.NO_WRAP);
            UpdateManifest.Signed signed = UpdateManifest.verify(envelope, key);
            return new UpdateRelease(signed, readMirror(values, "apk." + signed.manifest().apkSha256()),
                readMirror(values, "web." + signed.manifest().webSha256()));
        } catch (IOException | GeneralSecurityException | IllegalArgumentException e) {
            Log.w(TAG, "Could not read last verified update manifest");
            return null;
        }
    }

    void rememberCheckedRelease(UpdateRelease verified) {
        Properties values = new Properties();
        values.setProperty("manifest", Base64.encodeToString(verified.signed().envelope(), Base64.NO_WRAP));
        putMirror(values, "apk." + verified.manifest().apkSha256(), verified.apkMirror());
        putMirror(values, "web." + verified.manifest().webSha256(), verified.webMirror());
        File temporary = new File(root, "last-checked-release.new");
        try {
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                values.store(output, null);
                output.getFD().sync();
            }
            if (!temporary.renameTo(lastCheckedRelease)) throw new IOException("Unable to save update manifest");
        } catch (IOException e) {
            Log.w(TAG, "Could not save last verified update manifest");
        } finally {
            remove(temporary);
        }
    }

    private static UpdateMirror.Hint readMirror(Properties values, String key) {
        String url = values.getProperty(key);
        return url == null ? null : UpdateMirror.Hint.parse(url, null);
    }

    private static void putMirror(Properties values, String key, UpdateMirror.Hint hint) {
        if (hint != null) values.setProperty(key, hint.permanent() == null ? "" : hint.permanent().toString());
    }

    File createDownloadDirectory() throws IOException {
        File temporary = new File(root, TEMPORARY_PREFIX + UUID.randomUUID());
        if (!temporary.mkdir()) throw new IOException("Unable to create update download directory");
        return temporary;
    }

    File webDownloadFile(UpdateManifest manifest) {
        String name = PARTIAL_PREFIX + manifest.webSha256() + ".part";
        File[] superseded = root.listFiles((directory, child) -> child.startsWith(PARTIAL_PREFIX) && !child.equals(name));
        if (superseded != null) {
            for (File file : superseded) remove(file);
        }
        return new File(root, name);
    }

    boolean stage(UpdateManifest.Signed release, File temporary, File archive) throws IOException {
        UpdateManifest manifest = release.manifest();
        if (!accepts(manifest)) return false;
        UpdateArchive.verify(archive, manifest.webBytes(), manifest.webSha256());
        prepareStage(release, temporary, archive);
        if (!archive.delete()) throw new IOException("Unable to remove temporary update archive");
        boolean staged = publishStage(release, temporary);
        if (staged) prune();
        return staged;
    }

    void prepareStage(UpdateManifest.Signed release, File temporary, File archive) throws IOException {
        UpdateManifest manifest = release.manifest();
        boolean matchesApk = nativeVersion >= UpdateArchive.APK_ASSET_REUSE_MIN_NATIVE && nativeVersion == manifest.nativeVersion()
            && nativeVersion == manifest.nativeMin() && nativeVersion == manifest.nativeMax();
        UpdateArchive.extract(archive, new File(temporary, "site"), matchesApk ? apkAssets : null);
        saveManifest(new File(temporary, MANIFEST_FILE), release);
    }

    synchronized boolean publishStage(UpdateManifest.Signed release, File temporary) throws IOException {
        UpdateManifest manifest = release.manifest();
        if (!accepts(manifest)) return false;
        File releaseDirectory = new File(root, manifest.bundleId());
        remove(releaseDirectory);
        if (!temporary.renameTo(releaseDirectory)) throw new IOException("Unable to publish staged update");
        Site staged = new Site(manifest, new File(releaseDirectory, "site"));
        try {
            commit(new State(state.active(), state.previous(), staged, manifest.webVersion(), false, 0));
        } catch (IOException e) {
            remove(releaseDirectory);
            throw e;
        }
        Log.i(TAG, "Staged web " + staged.version());
        return true;
    }

    synchronized boolean beginTrial(Site candidate) throws IOException {
        if (state.inTrial() || !candidate.equals(state.staged())) return false;
        if (!UpdateArchive.hasIndex(candidate.directory())) {
            discardStaged();
            return false;
        }
        commit(new State(state.active(), state.previous(), candidate, state.highestVersion(), true, 0));
        Log.i(TAG, "Starting trial of web " + candidate.version());
        return true;
    }

    synchronized void confirmTrial() throws IOException {
        if (!state.inTrial()) return;
        Site confirmed = state.staged();
        commit(new State(confirmed, state.active(), null, state.highestVersion(), false, 0));
        Log.i(TAG, "Confirmed web " + confirmed.version());
    }

    synchronized void rejectTrial() {
        if (!state.inTrial()) return;
        discardStaged();
    }

    private void discardStaged() {
        int rejected = state.staged().version();
        State fallback = new State(state.active(), state.previous(), null, state.highestVersion(), false, rejected);
        try {
            commit(fallback);
        } catch (IOException e) {
            // An interrupted trial or a missing index will also be discarded on the next process start.
            state = fallback;
            Log.w(TAG, "Could not record rollback of web " + rejected);
        }
        Log.i(TAG, "Rolled back web " + rejected + " to " + versionOf(fallback.active()));
    }

    void prune() {
        State snapshot;
        synchronized (this) {
            snapshot = state;
        }
        File[] children = root.listFiles();
        if (children == null) return;
        for (File child : children) {
            String id = child.getName();
            if (id.startsWith(TEMPORARY_PREFIX) || (BUNDLE_ID.matcher(id).matches() && !referenced(snapshot, id))) {
                remove(child);
            }
        }
    }

    private State restore() throws IOException {
        if (!index.exists()) return new State(null, null, null, builtinVersion, false, 0);
        Properties values = new Properties();
        try (FileInputStream input = new FileInputStream(index)) {
            values.load(new ByteArrayInputStream(UpdateArchive.readBounded(input, 4096)));
        } catch (IllegalArgumentException e) {
            throw new IOException("Invalid update index", e);
        }

        Site active = readSite(values.getProperty("active"));
        Site previous = readSite(values.getProperty("previous"));
        if (active == null && values.containsKey("active")) {
            active = previous;
            previous = null;
            Log.i(TAG, "Recovered web " + versionOf(active));
        }
        Site staged = readSite(values.getProperty("staged"));
        int highestVersion;
        int failedVersion;
        try {
            highestVersion = Integer.parseInt(values.getProperty("highestVersion", Integer.toString(builtinVersion)));
            failedVersion = Integer.parseInt(values.getProperty("failedVersion", "0"));
        } catch (NumberFormatException e) {
            throw new IOException("Invalid stored update version", e);
        }
        highestVersion = Math.max(highestVersion, Math.max(versionOf(active), versionOf(staged)));
        boolean interrupted = "true".equals(values.getProperty("inTrial"));
        if (interrupted && staged != null) failedVersion = staged.version();
        if (failedVersion <= versionOf(active)) failedVersion = 0;
        if (interrupted || (staged != null && staged.version() <= versionOf(active))) {
            staged = null;
        }
        State restored = new State(active, previous, staged, highestVersion, false, failedVersion);

        if (interrupted) {
            Log.i(TAG, "Recovered web " + versionOf(active) + " after interrupted web trial");
            try {
                commit(restored);
            } catch (IOException e) {
                Log.w(TAG, "Could not clear interrupted web trial");
            }
        }
        return restored;
    }

    private Site readSite(String id) {
        if (id == null || !BUNDLE_ID.matcher(id).matches()) return null;
        File directory = new File(root, id);
        File site = new File(directory, "site");
        if (!UpdateArchive.hasIndex(site)) return null;
        try {
            UpdateManifest manifest = readManifest(new File(directory, MANIFEST_FILE)).manifest();
            if (id.equals(manifest.bundleId()) && manifest.fitsNative(nativeVersion) && manifest.webVersion() > builtinVersion) {
                return new Site(manifest, site);
            }
        } catch (IOException | GeneralSecurityException e) {
            Log.w(TAG, "Could not read verified web release metadata");
        }
        return null;
    }

    private UpdateManifest.Signed readManifest(File file) throws IOException, GeneralSecurityException {
        try (FileInputStream input = new FileInputStream(file)) {
            return UpdateManifest.verify(UpdateArchive.readBounded(input, UpdateManifest.MAX_ENVELOPE_BYTES), key);
        }
    }

    private static void saveManifest(File file, UpdateManifest.Signed release) throws IOException {
        try (FileOutputStream output = new FileOutputStream(file)) {
            output.write(release.envelope());
            output.getFD().sync();
        }
    }

    private void commit(State next) throws IOException {
        Properties values = new Properties();
        putSite(values, "active", next.active());
        putSite(values, "previous", next.previous());
        putSite(values, "staged", next.staged());
        values.setProperty("highestVersion", Integer.toString(next.highestVersion()));
        values.setProperty("inTrial", Boolean.toString(next.inTrial()));
        if (next.failedVersion() > 0) values.setProperty("failedVersion", Integer.toString(next.failedVersion()));
        File temporaryIndex = new File(root, "versions.new");
        try (FileOutputStream output = new FileOutputStream(temporaryIndex)) {
            values.store(output, null);
            output.getFD().sync();
        }
        if (!temporaryIndex.renameTo(index)) throw new IOException("Unable to commit local update index");
        state = next;
    }

    private static boolean referenced(State state, String id) {
        return id.equals(siteId(state.active())) || id.equals(siteId(state.previous())) || id.equals(siteId(state.staged()));
    }

    private static void putSite(Properties values, String name, Site site) {
        if (site != null) values.setProperty(name, site.manifest().bundleId());
    }

    private static String siteId(Site site) {
        return site == null ? null : site.manifest().bundleId();
    }

    int versionOf(Site site) {
        return site == null ? builtinVersion : site.version();
    }

    static void remove(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) remove(child);
        }
        file.delete();
    }
}
