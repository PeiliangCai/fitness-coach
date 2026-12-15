package app.fitnesscoach.mobile.updates;

import android.util.Base64;
import android.util.JsonReader;
import android.util.JsonToken;
import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

record UpdateManifest(
    int webVersion,
    int nativeMin,
    int nativeMax,
    String webSha256,
    long webBytes,
    int nativeVersion,
    String nativeLabel,
    String apkSha256,
    long apkBytes
) {
    static final int MAX_ENVELOPE_BYTES = 16 * 1024;
    static final long MAX_WEB_BYTES = 64 * 1024 * 1024L;
    static final long MAX_APK_BYTES = 512 * 1024 * 1024L;
    private static final Pattern SHA256 = Pattern.compile("[0-9a-fA-F]{64}");
    private static final Pattern POSITIVE_INTEGER = Pattern.compile("[1-9][0-9]*");

    record Signed(UpdateManifest manifest, byte[] envelope) {}
    record Apk(int version, String label, String sha256, long bytes) {}

    static PublicKey readKey(byte[] encoded) throws GeneralSecurityException {
        PublicKey key = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(encoded));
        if (!(key instanceof RSAPublicKey rsa) || rsa.getModulus().bitLength() < 2048) {
            throw new GeneralSecurityException("Invalid update verification key");
        }
        return key;
    }

    static Signed verify(byte[] envelope, PublicKey key) throws IOException, GeneralSecurityException {
        if (envelope.length == 0 || envelope.length > MAX_ENVELOPE_BYTES) {
            throw new IOException("Invalid update manifest size");
        }

        Map<String, String> outer = readFields(envelope, Collections.emptyList());
        if (outer.size() != 2) throw new IOException("Invalid update manifest envelope");
        byte[] payload = decodeBase64(outer.get("payload"));
        byte[] signature = decodeBase64(outer.get("signature"));
        Signature verifier = Signature.getInstance("SHA256withRSA");
        verifier.initVerify(key);
        verifier.update(payload);
        if (!verifier.verify(signature)) throw new GeneralSecurityException("Invalid update manifest signature");

        Map<String, String> fields = readFields(payload, Arrays.asList(
            "schema", "webVersion", "nativeMin", "nativeMax", "webBytes", "nativeVersion", "apkBytes"
        ));
        if (positiveNumber(fields, "schema", 1) != 1 || !"android-daily".equals(fields.get("channel"))) {
            throw new IOException("Unsupported update manifest");
        }

        int minimum = (int) positiveNumber(fields, "nativeMin", Integer.MAX_VALUE);
        int maximum = (int) positiveNumber(fields, "nativeMax", Integer.MAX_VALUE);
        int nativeVersion = (int) positiveNumber(fields, "nativeVersion", Integer.MAX_VALUE);
        String nativeLabel = fields.get("nativeLabel");
        if (nativeVersion < minimum || nativeVersion > maximum || nativeLabel == null || nativeLabel.trim().isEmpty() || nativeLabel.length() > 80
            || nativeLabel.chars().anyMatch(Character::isISOControl)) {
            throw new IOException("Invalid native version metadata");
        }

        UpdateManifest manifest = new UpdateManifest(
            (int) positiveNumber(fields, "webVersion", Integer.MAX_VALUE),
            minimum,
            maximum,
            digest(fields.get("webSha256")),
            positiveNumber(fields, "webBytes", MAX_WEB_BYTES),
            nativeVersion,
            nativeLabel,
            digest(fields.get("apkSha256")),
            positiveNumber(fields, "apkBytes", MAX_APK_BYTES)
        );
        return new Signed(manifest, envelope.clone());
    }

    boolean fitsNative(int version) {
        return version >= nativeMin && version <= nativeMax;
    }

    Apk apk() {
        return new Apk(nativeVersion, nativeLabel, apkSha256, apkBytes);
    }

    String bundleId() {
        return webVersion + "-" + webSha256;
    }

    private static Map<String, String> readFields(byte[] bytes, List<String> numericFields) throws IOException {
        String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
        Map<String, String> fields = new HashMap<>();
        try (JsonReader reader = new JsonReader(new StringReader(text))) {
            reader.beginObject();
            while (reader.hasNext()) {
                String name = reader.nextName();
                JsonToken expected = numericFields.contains(name) ? JsonToken.NUMBER : JsonToken.STRING;
                if (fields.containsKey(name) || reader.peek() != expected) {
                    throw new IOException("Invalid or duplicate update manifest field");
                }
                fields.put(name, reader.nextString());
            }
            reader.endObject();
            if (reader.peek() != JsonToken.END_DOCUMENT) throw new IOException("Unexpected manifest content");
        } catch (IllegalStateException e) {
            throw new IOException("Invalid update manifest JSON", e);
        }
        return fields;
    }

    private static byte[] decodeBase64(String value) throws IOException {
        if (value == null || value.isEmpty()) throw new IOException("Missing signed manifest data");
        try {
            byte[] result = Base64.decode(value, Base64.NO_WRAP);
            if (value.equals(Base64.encodeToString(result, Base64.NO_WRAP))) return result;
        } catch (IllegalArgumentException ignored) {
            // Canonical standard Base64 is required for the signed envelope.
        }
        throw new IOException("Invalid manifest Base64");
    }

    private static long positiveNumber(Map<String, String> fields, String name, long maximum) throws IOException {
        String text = fields.get(name);
        if (text != null && text.length() <= 10 && POSITIVE_INTEGER.matcher(text).matches()) {
            long value = Long.parseLong(text);
            if (value <= maximum) return value;
        }
        throw new IOException("Invalid manifest number " + name);
    }

    private static String digest(String value) throws IOException {
        if (value == null || !SHA256.matcher(value).matches()) throw new IOException("Invalid manifest digest");
        return value.toLowerCase(Locale.ROOT);
    }
}
