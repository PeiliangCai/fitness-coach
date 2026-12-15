package app.fitnesscoach.mobile.updates;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.io.IOException;
import java.util.Set;
import org.junit.Test;

public class UpdatePackageTest {
    private static final String PACKAGE = "app.fitnesscoach.mobile";
    private static final Set<String> SIGNERS = Set.of("first", "second");
    private static final UpdatePackage.Identity INSTALLED = identity(PACKAGE, 4, "1.3", SIGNERS);
    private static final UpdateManifest.Apk TARGET = new UpdateManifest.Apk(5, "1.4", "digest", 1);

    @Test
    public void permitsOnlyTheRequestedUpgradeForTheInstalledPackage() throws Exception {
        UpdatePackage.requireUpgrade(INSTALLED, identity(PACKAGE, 5, "1.4", Set.of("second", "first")), TARGET);
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(INSTALLED, identity("other", 5, "1.4", SIGNERS), TARGET));
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(INSTALLED, identity(PACKAGE, 5, "other", SIGNERS), TARGET));
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(INSTALLED, identity(PACKAGE, 6, "1.4", SIGNERS), TARGET));
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(INSTALLED, INSTALLED,
            new UpdateManifest.Apk(4, "1.3", "digest", 1)));
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(identity(PACKAGE, 2L << 32, "1.3", SIGNERS),
            identity(PACKAGE, 5, "1.4", SIGNERS), TARGET));
    }

    @Test
    public void requiresTheCompleteCurrentSignerSet() {
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(INSTALLED,
            identity(PACKAGE, 5, "1.4", Set.of("first", "different")), TARGET));
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(INSTALLED,
            identity(PACKAGE, 5, "1.4", Set.of("first")), TARGET));
        assertThrows(IOException.class, () -> UpdatePackage.requireUpgrade(identity(PACKAGE, 4, "1.3", Set.of()),
            identity(PACKAGE, 5, "1.4", Set.of()), TARGET));
    }

    @Test
    public void reportsRejectedRequestsWithoutClaimingInstallationStarted() {
        assertEquals(UpdateInstaller.Request.BUSY, UpdateInstaller.checkRequest(5, true, false, TARGET));
        assertEquals(UpdateInstaller.Request.INSTALLED, UpdateInstaller.checkRequest(4, false, true, TARGET));
        assertEquals(UpdateInstaller.Request.CHANGED, UpdateInstaller.checkRequest(5, false, false, null));
        assertEquals(UpdateInstaller.Request.CHANGED, UpdateInstaller.checkRequest(6, false, false, TARGET));
        assertEquals(UpdateInstaller.Request.ACCEPTED, UpdateInstaller.checkRequest(5, false, false, TARGET));
    }

    private static UpdatePackage.Identity identity(String name, long code, String label, Set<String> certificates) {
        return new UpdatePackage.Identity(name, new UpdatePackage.Version(code, label), certificates);
    }
}
