package app.fitnesscoach.mobile.updates;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class UpdateArchiveTest {
    private static final String RETAINED = "fitness-apk-assets.tsv";
    private static final String RETAINED_HEADER = "fitness-apk-assets-v1\n";
    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test
    public void verifiesExpectedBytesAndExtractsRootPageAndAssets() throws Exception {
        File archive = zip("index.html", "assets/app.js");
        byte[] bytes = Files.readAllBytes(archive.toPath());
        String digest = UpdateArchive.hex(UpdateArchive.sha256().digest(bytes));
        UpdateArchive.verify(archive, bytes.length, digest);
        assertThrows(IOException.class, () -> UpdateArchive.verify(archive, bytes.length - 1, digest));

        byte[] corrupted = bytes.clone();
        corrupted[bytes.length - 1] ^= 1;
        Files.write(archive.toPath(), corrupted);
        assertThrows(IOException.class, () -> UpdateArchive.verify(archive, bytes.length, digest));

        Files.write(archive.toPath(), bytes);
        File site = new File(temporary.getRoot(), "site");
        UpdateArchive.extract(archive, site);
        assertTrue(UpdateArchive.hasIndex(site));
        byte[] script = Files.readAllBytes(new File(site, "assets/app.js").toPath());
        assertEquals("assets/app.js", new String(script, StandardCharsets.UTF_8));
    }

    @Test
    public void validatesStreamedApkLengthAndDigestBeforeReportingComplete() throws Exception {
        byte[] bytes = new byte[3 * UpdateArchive.BUFFER_BYTES];
        byte[] corrupted = bytes.clone();
        corrupted[corrupted.length - 1] ^= 1;
        UpdateManifest.Apk apk = new UpdateManifest.Apk(5, "1.4", UpdateArchive.hex(UpdateArchive.sha256().digest(bytes)), bytes.length);
        List<Integer> progress = new ArrayList<>();
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        UpdateArchive.copyVerified(new ByteArrayInputStream(bytes), output, apk.bytes(), apk.sha256(), () -> false, progress::add);
        assertArrayEquals(bytes, output.toByteArray());
        assertEquals(List.of(33, 66, 100), progress);

        for (byte[] invalid : List.of(corrupted, Arrays.copyOf(bytes, bytes.length - 1), Arrays.copyOf(bytes, bytes.length + 1))) {
            progress.clear();
            assertThrows(IOException.class, () -> UpdateArchive.copyVerified(new ByteArrayInputStream(invalid),
                new ByteArrayOutputStream(), apk.bytes(), apk.sha256(), () -> false, progress::add));
            assertFalse(progress.contains(100));
        }
    }

    @Test
    public void canceledApkTransferStopsBeforeCopyingRemainingBytes() {
        byte[] bytes = new byte[3 * UpdateArchive.BUFFER_BYTES];
        UpdateManifest.Apk apk = new UpdateManifest.Apk(5, "1.4", UpdateArchive.hex(UpdateArchive.sha256().digest(bytes)), bytes.length);
        AtomicBoolean canceled = new AtomicBoolean();
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        assertThrows(InterruptedIOException.class, () -> UpdateArchive.copyVerified(new ByteArrayInputStream(bytes), output,
            apk.bytes(), apk.sha256(), canceled::get, percent -> canceled.set(true)));
        assertEquals(UpdateArchive.BUFFER_BYTES, output.size());
    }

    @Test
    public void rejectsTraversalAbsoluteAndConflictingFilePaths() throws Exception {
        String[] unsafe = { "../escaped", "assets/../escaped", "/escaped", "C:/escaped", "assets\\escaped", "assets//escaped" };
        for (int i = 0; i < unsafe.length; i++) {
            File archive = zip("index.html", unsafe[i]);
            File site = new File(temporary.getRoot(), "site-" + i);
            assertThrows(unsafe[i], IOException.class, () -> UpdateArchive.extract(archive, site));
        }
        assertFalse(new File(temporary.getRoot(), "escaped").exists());

        File conflict = zip("index.html", "assets/x", "assets");
        assertThrows(IOException.class, () -> UpdateArchive.extract(conflict, new File(temporary.getRoot(), "conflict")));

        File missing = zip("site/index.html");
        assertThrows(IOException.class, () -> UpdateArchive.extract(missing, new File(temporary.getRoot(), "missing")));
    }

    @Test
    public void boundsCompressedEntryCountAndExpandedFileSize() throws Exception {
        String[] entries = new String[2049];
        entries[0] = "index.html";
        for (int i = 1; i < entries.length; i++) entries[i] = "assets/" + i + ".js";
        File excessive = zip(entries);
        assertThrows(IOException.class, () -> UpdateArchive.extract(excessive, new File(temporary.getRoot(), "excessive")));

        File oversized = temporary.newFile();
        try (ZipOutputStream out = new ZipOutputStream(Files.newOutputStream(oversized.toPath()))) {
            write(out, "index.html");
            out.putNextEntry(new ZipEntry("large.data"));
            byte[] buffer = new byte[1024 * 1024];
            for (int i = 0; i < 65; i++) out.write(buffer);
            out.closeEntry();
        }
        assertThrows(IOException.class, () -> UpdateArchive.extract(oversized, new File(temporary.getRoot(), "oversized")));
    }

    @Test
    public void extractsACompletePageFromArchiveAndApkAssets() throws Exception {
        Map<String, byte[]> bundled = Map.of("images/训练.webp", new byte[] {0, 1, 7, 9}, "fonts/empty.WOFF2", new byte[0]);
        File archive = compactZip(RETAINED_HEADER + row("images/训练.webp", bundled.get("images/训练.webp"))
            + row("fonts/empty.WOFF2", bundled.get("fonts/empty.WOFF2")), "index.html", "assets/app.js", "images/changed.webp");
        File site = new File(temporary.getRoot(), "restored");
        UpdateArchive.extract(archive, site, name -> new ByteArrayInputStream(bundled.get(name)));
        assertTrue(UpdateArchive.hasIndex(site));
        assertFalse(new File(site, RETAINED).exists());
        assertArrayEquals("assets/app.js".getBytes(StandardCharsets.UTF_8), Files.readAllBytes(new File(site, "assets/app.js").toPath()));
        assertArrayEquals("images/changed.webp".getBytes(StandardCharsets.UTF_8),
            Files.readAllBytes(new File(site, "images/changed.webp").toPath()));
        for (Map.Entry<String, byte[]> asset : bundled.entrySet()) {
            assertArrayEquals(asset.getValue(), Files.readAllBytes(new File(site, asset.getKey()).toPath()));
        }
    }

    @Test
    public void rejectsAssetsUnavailableFromTheApkOrWithWrongLengthOrDigest() throws Exception {
        File archive = compactZip(RETAINED_HEADER + row("images/a.webp", new byte[] {1, 2}), "index.html");
        assertThrows(IOException.class, () -> UpdateArchive.extract(archive, new File(temporary.getRoot(), "unsupported")));
        assertThrows(IOException.class, () -> UpdateArchive.extract(archive, new File(temporary.getRoot(), "missing-asset"), name -> {
            throw new IOException("APK asset absent");
        }));
        int index = 0;
        for (byte[] invalid : List.of(new byte[] {1}, new byte[] {1, 2, 3}, new byte[] {1, 3})) {
            File site = new File(temporary.getRoot(), "invalid-asset-" + index++);
            assertThrows(IOException.class, () -> UpdateArchive.extract(archive, site, name -> new ByteArrayInputStream(invalid)));
        }
    }

    @Test
    public void rejectsMalformedMetadataAndConflictingAssetPaths() throws Exception {
        byte[] content = {1};
        String asset = "images/a.webp";
        String valid = row(asset, content);
        int index = 0;
        for (String metadata : List.of(
            "fitness-apk-assets-v2\n" + valid,
            RETAINED_HEADER,
            RETAINED_HEADER + valid.stripTrailing(),
            RETAINED_HEADER + valid + valid,
            RETAINED_HEADER + row("images/../a.webp", content),
            RETAINED_HEADER + row("fonts/.private/model.woff", content),
            RETAINED_HEADER + row("images/active.svg", content),
            RETAINED_HEADER + row("assets/app.js", content),
            RETAINED_HEADER + row("assets/" + "a/".repeat(32) + "app.webp", content),
            RETAINED_HEADER + asset + "\t01\t" + "0".repeat(64) + "\n",
            RETAINED_HEADER + asset + "\t1\t" + "z".repeat(64) + "\n"
        )) {
            File archive = compactZip(metadata, "index.html");
            File site = new File(temporary.getRoot(), "invalid-metadata-" + index++);
            assertThrows(metadata, IOException.class, () -> UpdateArchive.extract(archive, site, name -> new ByteArrayInputStream(content)));
        }
        for (String file : List.of(asset, asset + "/", asset + "/b.webp", "images", RETAINED + "/b.webp")) {
            File archive = compactZip(RETAINED_HEADER + valid, "index.html", file);
            File site = new File(temporary.getRoot(), "conflicting-asset-" + index++);
            assertThrows(file, IOException.class, () -> UpdateArchive.extract(archive, site, name -> new ByteArrayInputStream(content)));
        }
    }

    @Test
    public void enforcesSharedExpansionLimitsBeforeReadingApkAssets() throws Exception {
        String digest = "0".repeat(64);
        StringBuilder excessiveCount = new StringBuilder(RETAINED_HEADER);
        for (int i = 0; i < 2047; i++) excessiveCount.append("images/").append(i).append(".webp\t1\t").append(digest).append('\n');
        int index = 0;
        for (String metadata : List.of(
            excessiveCount.toString(),
            RETAINED_HEADER + "images/a.webp\t67108865\t" + digest + "\n",
            RETAINED_HEADER + "images/a.webp\t67108864\t" + digest + "\nimages/b.webp\t67108864\t" + digest + "\n",
            RETAINED_HEADER + "a".repeat(512 * 1024)
        )) {
            File archive = compactZip(metadata, "index.html", "assets/app.js");
            File site = new File(temporary.getRoot(), "retained-limit-" + index++);
            assertThrows(IOException.class, () -> UpdateArchive.extract(archive, site, name -> {
                throw new AssertionError("opened an APK asset before checking expansion limits");
            }));
        }
    }

    private File compactZip(String metadata, String... names) throws IOException {
        File archive = temporary.newFile();
        try (ZipOutputStream output = new ZipOutputStream(Files.newOutputStream(archive.toPath()))) {
            for (String name : names) write(output, name);
            output.putNextEntry(new ZipEntry(RETAINED));
            output.write(metadata.getBytes(StandardCharsets.UTF_8));
            output.closeEntry();
        }
        return archive;
    }

    private static String row(String name, byte[] content) {
        return name + "\t" + content.length + "\t" + UpdateArchive.hex(UpdateArchive.sha256().digest(content)) + "\n";
    }

    private File zip(String... names) throws IOException {
        File archive = temporary.newFile();
        try (ZipOutputStream out = new ZipOutputStream(Files.newOutputStream(archive.toPath()))) {
            for (String name : names) write(out, name);
        }
        return archive;
    }

    private static void write(ZipOutputStream output, String name) throws IOException {
        output.putNextEntry(new ZipEntry(name));
        if (!name.endsWith("/")) output.write(name.getBytes(StandardCharsets.UTF_8));
        output.closeEntry();
    }
}
