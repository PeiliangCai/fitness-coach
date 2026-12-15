package app.fitnesscoach.mobile.updates;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import app.fitnesscoach.mobile.BuildConfig;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class UpdatePackageInstrumentedTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();

    @Test
    public void readsActualInstalledVersionAndArchiveSignersWithoutAllowingReinstall() throws Exception {
        File apk = new File(context.getApplicationInfo().sourceDir);
        UpdatePackage.Identity installed = UpdatePackage.installedIdentity(context);
        assertEquals(installed.version(), UpdatePackage.installedVersion(context));
        assertEquals(BuildConfig.VERSION_CODE, installed.version().code());
        assertEquals(BuildConfig.VERSION_NAME, installed.version().label());
        assertFalse(installed.certificates().isEmpty());
        assertEquals(installed, UpdatePackage.archiveIdentity(context, apk));
        assertThrows(IOException.class, () -> UpdatePackage.verify(context, apk,
            new UpdateManifest.Apk(BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME, "digest", apk.length())));
    }

    @SuppressWarnings("deprecation")
    @Test
    public void declaresInstallPermissionOnlyForDailyUpdates() throws Exception {
        PackageManager packages = context.getPackageManager();
        String[] permissions = packages.getPackageInfo(context.getPackageName(), PackageManager.GET_PERMISSIONS).requestedPermissions;
        assertEquals(BuildConfig.DAILY_UPDATES, Arrays.asList(permissions).contains(Manifest.permission.REQUEST_INSTALL_PACKAGES));
        assertEquals(BuildConfig.DAILY_UPDATES, packages.resolveContentProvider(context.getPackageName() + ".updates.apk", 0) != null);
    }

    @Test
    public void cannotLaunchWhenThereIsNoSystemHandler() {
        Intent intent = new Intent("app.fitnesscoach.mobile.test.MISSING_APK_INSTALLER", Uri.parse("content://fitness-updates/test.apk"));
        assertNull(UpdateInstaller.systemActivity(context.getPackageManager(), intent, Manifest.permission.INSTALL_PACKAGES));
    }
}
