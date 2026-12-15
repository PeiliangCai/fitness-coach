package app.fitnesscoach.mobile.updates;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.PublicKey;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

record UpdateRelease(UpdateManifest.Signed signed, UpdateMirror.Hint apkMirror, UpdateMirror.Hint webMirror) {
    static final String MIRROR_HINTS = "X-Fitness-Mirror-Hints";

    static UpdateRelease verify(byte[] envelope, PublicKey key, Map<String, List<String>> headers)
        throws IOException, GeneralSecurityException {
        UpdateManifest.Signed signed = UpdateManifest.verify(envelope, key);
        List<String> advertised = values(headers, MIRROR_HINTS);
        if (advertised.isEmpty()) return new UpdateRelease(signed, null, null);
        if (!"1".equals(single(advertised))) {
            return new UpdateRelease(signed, UpdateMirror.Hint.DISABLED, UpdateMirror.Hint.DISABLED);
        }
        return new UpdateRelease(signed,
            UpdateMirror.Hint.parse(single(values(headers, "X-Fitness-Apk-Mirror")), single(values(headers, "X-Fitness-Apk-CDN"))),
            UpdateMirror.Hint.parse(single(values(headers, "X-Fitness-Web-Mirror")), single(values(headers, "X-Fitness-Web-CDN"))));
    }

    UpdateManifest manifest() {
        return signed.manifest();
    }

    UpdateRelease reuseMirrors(UpdateRelease previous) {
        if (previous == null) return this;
        return new UpdateRelease(signed,
            reuse(apkMirror, manifest().apkSha256(), previous.apkMirror, previous.manifest().apkSha256()),
            reuse(webMirror, manifest().webSha256(), previous.webMirror, previous.manifest().webSha256()));
    }

    private static UpdateMirror.Hint reuse(UpdateMirror.Hint fresh, String digest, UpdateMirror.Hint cached, String cachedDigest) {
        if (fresh != null || cached == null || !digest.equals(cachedDigest)) return fresh;
        return cached.withoutDirect();
    }

    private static List<String> values(Map<String, List<String>> headers, String name) {
        List<String> matches = new ArrayList<>(1);
        for (Map.Entry<String, List<String>> header : headers.entrySet()) {
            if (name.equalsIgnoreCase(header.getKey())) matches.addAll(header.getValue());
        }
        return matches;
    }

    private static String single(List<String> values) {
        return values.size() == 1 ? values.get(0) : null;
    }
}
