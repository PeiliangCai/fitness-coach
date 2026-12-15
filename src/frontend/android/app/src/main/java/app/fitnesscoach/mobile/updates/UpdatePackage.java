package app.fitnesscoach.mobile.updates;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import androidx.core.content.pm.PackageInfoCompat;
import java.io.File;
import java.io.IOException;
import java.util.HashSet;
import java.util.Set;

final class UpdatePackage {
    record Version(long code, String label) {}
    record Identity(String name, Version version, Set<String> certificates) {}

    private UpdatePackage() {}

    static Version installedVersion(Context context) throws IOException {
        return version(readInstalled(context, 0));
    }

    static void verify(Context context, File apk, UpdateManifest.Apk target) throws IOException {
        requireUpgrade(installedIdentity(context), archiveIdentity(context, apk), target);
    }

    static Identity installedIdentity(Context context) throws IOException {
        return identity(readInstalled(context, signingFlags()));
    }

    static Identity archiveIdentity(Context context, File apk) throws IOException {
        PackageInfo archive = context.getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), signingFlags());
        if (archive == null) throw new IOException("Invalid APK archive");
        return identity(archive);
    }

    static void requireUpgrade(Identity installed, Identity archive, UpdateManifest.Apk target) throws IOException {
        if (!installed.name().equals(archive.name())) throw new IOException("APK belongs to another application");
        if (target.version() <= installed.version().code() || target.version() != archive.version().code()
            || !target.label().equals(archive.version().label())) {
            throw new IOException("APK version does not match the requested upgrade");
        }
        if (installed.certificates().isEmpty() || !installed.certificates().equals(archive.certificates())) {
            throw new IOException("APK signing certificates differ from the installed application");
        }
    }

    private static Version version(PackageInfo info) throws IOException {
        long code = PackageInfoCompat.getLongVersionCode(info);
        if (code <= 0 || info.versionName == null) throw new IOException("Invalid APK package version");
        return new Version(code, info.versionName);
    }

    @SuppressWarnings("deprecation")
    private static PackageInfo readInstalled(Context context, int flags) throws IOException {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), flags);
        } catch (PackageManager.NameNotFoundException e) {
            throw new IOException("Unable to read the installed application", e);
        }
    }

    @SuppressWarnings("deprecation")
    private static int signingFlags() {
        return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }

    @SuppressWarnings("deprecation")
    private static Identity identity(PackageInfo info) throws IOException {
        Signature[] signatures = info.signatures;
        if (Build.VERSION.SDK_INT >= 28) {
            signatures = info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
        }
        Set<String> certificates = new HashSet<>();
        if (signatures != null) {
            for (Signature signature : signatures) {
                certificates.add(UpdateArchive.hex(UpdateArchive.sha256().digest(signature.toByteArray())));
            }
        }
        return new Identity(info.packageName, version(info), certificates);
    }
}
