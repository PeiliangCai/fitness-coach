package app.fitnesscoach.mobile.updates;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.IntConsumer;
import java.util.regex.Pattern;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

final class UpdateArchive {
    static final int BUFFER_BYTES = 32 * 1024;
    static final int APK_ASSET_REUSE_MIN_NATIVE = 10;
    private static final String APK_ASSET_ENTRY = "fitness-apk-assets.tsv";
    private static final String APK_ASSET_HEADER = "fitness-apk-assets-v1";
    private static final int MAX_APK_ASSET_METADATA_BYTES = 512 * 1024;
    private static final int MAX_ENTRIES = 2048;
    private static final long MAX_EXPANDED_BYTES = 128 * 1024 * 1024L;
    private static final long MAX_FILE_BYTES = 64 * 1024 * 1024L;
    private static final Pattern ASSET_SIZE = Pattern.compile("0|[1-9][0-9]{0,7}");
    private static final Pattern ASSET_DIGEST = Pattern.compile("[a-f0-9]{64}");
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private UpdateArchive() {}

    static final class InvalidArchiveException extends IOException {
        InvalidArchiveException(String message) { super(message); }
    }

    @FunctionalInterface
    interface ApkAssetSource {
        InputStream open(String path) throws IOException;
    }

    private record RetainedAsset(String name, long bytes, String digest) {}

    static byte[] readBounded(InputStream input, int limit) throws IOException {
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int read;
        while ((read = input.read(buffer)) != -1) {
            if (read > limit - result.size()) throw new IOException("Update response exceeds its size limit");
            result.write(buffer, 0, read);
        }
        return result.toByteArray();
    }

    static void verify(File zip, long expectedBytes, String expectedDigest) throws IOException {
        verify(zip, expectedBytes, expectedDigest, () -> false);
    }

    static void verify(File zip, long expectedBytes, String expectedDigest, BooleanSupplier canceled) throws IOException {
        if (zip.length() != expectedBytes) throw new InvalidArchiveException("Unexpected update archive size");
        MessageDigest digest = sha256();
        byte[] buffer = new byte[BUFFER_BYTES];
        long total = 0;
        try (InputStream in = new FileInputStream(zip)) {
            int read;
            while ((read = in.read(buffer)) != -1) {
                UpdateTransport.requireNotCanceled(canceled);
                total += read;
                if (total > expectedBytes) throw new InvalidArchiveException("Unexpected update archive size");
                digest.update(buffer, 0, read);
            }
        }
        UpdateTransport.requireNotCanceled(canceled);
        if (total != expectedBytes || !expectedDigest.equals(hex(digest.digest()))) {
            throw new InvalidArchiveException("Invalid update archive digest");
        }
    }

    static void copyVerified(InputStream input, OutputStream output, long expectedBytes, String expectedDigest,
                             BooleanSupplier canceled, IntConsumer progress) throws IOException {
        copyVerified(input, output, expectedBytes, expectedDigest, canceled, progress, new byte[BUFFER_BYTES]);
    }

    private static void copyVerified(InputStream input, OutputStream output, long expectedBytes, String expectedDigest,
                                     BooleanSupplier canceled, IntConsumer progress, byte[] buffer) throws IOException {
        MessageDigest digest = sha256();
        long total = 0;
        int lastReported = 0;
        while (!canceled.getAsBoolean()) {
            int read = input.read(buffer);
            if (read == -1) break;
            if (read == 0) continue;
            total += read;
            if (total > expectedBytes) throw new IOException("Unexpected update artifact size");
            digest.update(buffer, 0, read);
            output.write(buffer, 0, read);
            int percent = (int) (total * 100 / expectedBytes);
            if (percent < 100 && percent >= lastReported + 5) {
                progress.accept(percent);
                lastReported = percent;
            }
        }
        if (canceled.getAsBoolean()) throw new InterruptedIOException("Update download canceled");
        if (total != expectedBytes || !expectedDigest.equals(hex(digest.digest()))) {
            throw new IOException("Update artifact bytes do not match the signed manifest");
        }
        progress.accept(100);
    }

    static void extract(File archive, File site) throws IOException {
        extract(archive, site, null);
    }

    static void extract(File archive, File site, ApkAssetSource apkAssets) throws IOException {
        if (!site.mkdir()) throw new IOException("Unable to create update site");
        String prefix = site.getCanonicalPath() + File.separator;
        Set<String> names = new HashSet<>();
        byte[] buffer = new byte[BUFFER_BYTES];
        long total = 0;

        try (ZipFile zip = new ZipFile(archive)) {
            if (zip.size() > MAX_ENTRIES) throw new IOException("Too many update archive entries");
            ZipEntry retained = null;
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String rawName = entry.getName();
                String name = safeName(entry.isDirectory() ? rawName.substring(0, rawName.length() - 1) : rawName);
                if (name.equals(APK_ASSET_ENTRY)) {
                    if (retained != null || entry.isDirectory() || apkAssets == null) {
                        throw new IOException("Unexpected packaged APK asset metadata");
                    }
                    retained = entry;
                    continue;
                }
                if (name.startsWith(APK_ASSET_ENTRY + "/")) throw new IOException("Conflicting APK asset metadata path");
                File target = targetFile(site, prefix, names, name);
                long size = entry.getSize();
                checkExpandedSize(size, total);
                if (entry.isDirectory()) {
                    if (size != 0) throw new IOException("Unexpected directory contents");
                    createDirectories(target);
                } else {
                    createFile(target);
                    try (FileOutputStream output = new FileOutputStream(target)) {
                        copyZipEntry(zip, entry, output, buffer);
                        output.getFD().sync();
                    }
                }
                total += size;
            }
            if (!hasIndex(site)) throw new IOException("Update archive has no entry page");
            if (retained != null) {
                List<RetainedAsset> assets = readRetainedAssets(zip, retained, buffer, names.size(), total);
                for (RetainedAsset asset : assets) {
                    File target = targetFile(site, prefix, names, asset.name());
                    try (InputStream input = apkAssets.open(asset.name())) {
                        createFile(target);
                        try (FileOutputStream output = new FileOutputStream(target)) {
                            copyVerified(input, output, asset.bytes(), asset.digest(), () -> false, percent -> {}, buffer);
                            output.getFD().sync();
                        }
                    }
                }
            }
        }
    }

    static boolean hasIndex(File site) {
        File index = new File(site, "index.html");
        return index.isFile() && index.length() > 0;
    }

    static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            result.append(HEX[(value & 0xFF) >>> 4]);
            result.append(HEX[value & 0x0F]);
        }
        return result.toString();
    }

    private static List<RetainedAsset> readRetainedAssets(ZipFile zip, ZipEntry entry, byte[] buffer, int entries,
                                                         long total) throws IOException {
        if (entry.getSize() <= 0 || entry.getSize() > MAX_APK_ASSET_METADATA_BYTES) {
            throw new IOException("Invalid packaged APK asset metadata size");
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream((int) entry.getSize());
        copyZipEntry(zip, entry, output, buffer);
        String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(output.toByteArray())).toString();
        String[] lines = text.split("\n", -1);
        if (lines.length < 3 || !APK_ASSET_HEADER.equals(lines[0]) || !lines[lines.length - 1].isEmpty()) {
            throw new IOException("Invalid packaged APK asset metadata");
        }
        if (lines.length - 2 > MAX_ENTRIES - entries) throw new IOException("Too many update archive entries");

        List<RetainedAsset> assets = new ArrayList<>(lines.length - 2);
        for (int i = 1; i < lines.length - 1; i++) {
            String[] fields = lines[i].split("\t", -1);
            if (fields.length != 3 || !ASSET_SIZE.matcher(fields[1]).matches() || !ASSET_DIGEST.matcher(fields[2]).matches()) {
                throw new IOException("Invalid packaged APK asset metadata row");
            }
            String name = safeName(fields[0]);
            if (!isReusableAsset(name)) throw new IOException("Unsupported packaged APK asset path");
            long size = Long.parseLong(fields[1]);
            checkExpandedSize(size, total);
            total += size;
            assets.add(new RetainedAsset(name, size, fields[2]));
        }
        return assets;
    }

    private static boolean isReusableAsset(String name) {
        int slash = name.indexOf('/');
        int dot = name.lastIndexOf('.');
        if (slash < 0 || dot <= name.lastIndexOf('/') + 1 || name.contains("/.") || name.startsWith(".")) return false;
        String folder = name.substring(0, slash);
        String extension = name.substring(dot + 1).toLowerCase(Locale.ROOT);
        return switch (extension) {
            case "avif", "gif", "ico", "jpeg", "jpg", "png", "webp" -> folder.equals("assets") || folder.equals("images");
            case "otf", "ttf", "woff", "woff2" -> folder.equals("assets") || folder.equals("fonts");
            case "m4a", "mp3", "mp4", "wav" -> folder.equals("assets");
            default -> false;
        };
    }

    private static void checkExpandedSize(long size, long total) throws IOException {
        if (size < 0 || size > MAX_FILE_BYTES || size > MAX_EXPANDED_BYTES - total) {
            throw new IOException("Update archive exceeds extraction limits");
        }
    }

    private static File targetFile(File site, String prefix, Set<String> names, String name) throws IOException {
        File target = new File(site, name);
        if (!names.add(name) || !target.getCanonicalPath().startsWith(prefix)) {
            throw new IOException("Invalid or duplicate update archive path");
        }
        return target;
    }

    private static String safeName(String name) throws IOException {
        if (name.isEmpty() || name.length() > 1024 || name.indexOf('\\') >= 0 || name.indexOf(':') >= 0
            || name.chars().anyMatch(Character::isISOControl)) {
            throw new IOException("Invalid update archive path");
        }
        String[] parts = name.split("/", -1);
        if (parts.length > 32) throw new IOException("Update archive path is too deep");
        for (String part : parts) {
            if (part.isEmpty() || part.equals(".") || part.equals("..")) {
                throw new IOException("Invalid update archive path component");
            }
        }
        return name;
    }

    private static void createDirectories(File directory) throws IOException {
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Invalid update archive directory");
    }

    private static void createFile(File target) throws IOException {
        createDirectories(target.getParentFile());
        if (!target.createNewFile()) throw new IOException("Conflicting update archive entry");
    }

    private static void copyZipEntry(ZipFile zip, ZipEntry entry, OutputStream output, byte[] buffer) throws IOException {
        long size = entry.getSize();
        long total = 0;
        CRC32 crc = new CRC32();
        try (InputStream in = zip.getInputStream(entry)) {
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > size) throw new IOException("Unexpected update archive entry size");
                crc.update(buffer, 0, read);
                output.write(buffer, 0, read);
            }
            if (total != size || crc.getValue() != entry.getCrc()) throw new IOException("Damaged update archive entry");
        }
    }
}
