package app.fitnesscoach.mobile.updates;

import java.io.File;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.regex.Pattern;

final class ApkUpdateCache {
    private static final Pattern FILE_NAME = Pattern.compile("[a-f0-9]{64}\\.apk");
    private static final Pattern LEGACY_NAME = Pattern.compile("[1-9][0-9]{0,9}-[a-f0-9]{64}\\.apk");

    @FunctionalInterface
    interface FileAction {
        void run(File file) throws IOException;
    }

    private final File partialDirectory;
    private final File readyDirectory;
    private final File legacyDirectory;

    ApkUpdateCache(File files, File cache) {
        File directory = new File(files, "fitness-apk-updates");
        partialDirectory = new File(directory, "partial");
        readyDirectory = new File(directory, "ready");
        legacyDirectory = new File(cache, "fitness-apk-updates");
    }

    File readyFile(UpdateManifest.Apk target) {
        return new File(readyDirectory, target.sha256() + ".apk");
    }

    boolean ready(UpdateManifest.Apk target) {
        return matchesSize(readyFile(target), target) || matchesSize(legacyFile(target), target);
    }

    long retained(UpdateManifest.Apk target) {
        File partial = partialFile(target);
        long length = partial.length();
        return partial.isFile() && length <= target.bytes() ? length : 0;
    }

    File prepare(UpdateManifest.Apk target, BooleanSupplier canceled, Consumer<UpdateDownload.Progress> progress,
                 FileAction fetch, FileAction verifyPackage) throws IOException {
        UpdateTransport.requireNotCanceled(canceled);
        File ready = readyFile(target);
        if (verifyCached(ready, target, canceled, progress, verifyPackage)) return ready;
        File legacy = legacyFile(target);
        if (verifyCached(legacy, target, canceled, progress, verifyPackage)) return publish(legacy, ready);

        requireDirectory(partialDirectory);
        File partial = partialFile(target);
        fetch.run(partial);
        UpdateTransport.requireNotCanceled(canceled);
        try {
            verifyPackage.run(partial);
        } catch (IOException | RuntimeException invalid) {
            UpdateStore.remove(partial);
            throw invalid;
        }
        UpdateTransport.requireNotCanceled(canceled);
        return publish(partial, ready);
    }

    void prune(UpdateManifest.Apk active, boolean offerKnown, File sharedApk) {
        pruneDirectory(partialDirectory, FILE_NAME, active == null ? null : partialFile(active), offerKnown, null);
        pruneDirectory(readyDirectory, FILE_NAME, active == null ? null : readyFile(active), offerKnown, sharedApk);
        pruneDirectory(legacyDirectory, LEGACY_NAME, active == null ? null : legacyFile(active), offerKnown, null);
    }

    private File partialFile(UpdateManifest.Apk target) {
        return new File(partialDirectory, target.sha256() + ".apk");
    }

    private File legacyFile(UpdateManifest.Apk target) {
        return new File(legacyDirectory, target.version() + "-" + target.sha256() + ".apk");
    }

    private static boolean verifyCached(File file, UpdateManifest.Apk target, BooleanSupplier canceled,
                                        Consumer<UpdateDownload.Progress> progress, FileAction verifyPackage) throws IOException {
        if (!file.exists()) return false;
        if (matchesSize(file, target)) {
            try {
                progress.accept(new UpdateDownload.Progress(target.bytes(), target.bytes(), null, true));
                UpdateArchive.verify(file, target.bytes(), target.sha256(), canceled);
                verifyPackage.run(file);
                UpdateTransport.requireNotCanceled(canceled);
                return true;
            } catch (InterruptedIOException interrupted) {
                throw interrupted;
            } catch (IOException | RuntimeException invalid) {
                // An unusable ready file is discarded before trying the partial or network copy.
            }
        }
        UpdateStore.remove(file);
        return false;
    }

    private static boolean matchesSize(File file, UpdateManifest.Apk target) {
        return file.isFile() && file.length() == target.bytes();
    }

    private static File publish(File verified, File ready) throws IOException {
        requireDirectory(ready.getParentFile());
        if (!verified.renameTo(ready)) throw new IOException("Unable to save verified APK");
        return ready;
    }

    private static void requireDirectory(File directory) throws IOException {
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Unable to store APK");
    }

    private static void pruneDirectory(File directory, Pattern names, File active, boolean offerKnown, File sharedApk) {
        File[] files = directory.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.equals(sharedApk)) continue;
            if (!file.isFile() || !names.matcher(file.getName()).matches() || file.length() > UpdateManifest.MAX_APK_BYTES
                || offerKnown && !file.equals(active)) {
                UpdateStore.remove(file);
            }
        }
    }
}
