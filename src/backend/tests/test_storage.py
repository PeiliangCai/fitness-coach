import os
import stat
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from fitness_server.storage.database import Database


@unittest.skipUnless(os.name == "posix", "POSIX file modes")
class StoragePermissionsTest(unittest.TestCase):
    def test_existing_database_and_wal_permissions(self):
        with TemporaryDirectory() as temporary:
            shared = Path(temporary) / "shared"
            shared.mkdir()
            shared.chmod(0o755)
            if stat.S_IMODE(shared.stat().st_mode) != 0o755:
                self.skipTest("Temporary filesystem does not implement POSIX modes")
            path = shared / "existing.sqlite3"
            database = Database(path, "test")
            database.initialize()

            with database.connect() as writer:
                with writer:
                    writer.execute("INSERT INTO service_metadata VALUES ('data_fixture', 'preserved')")
                files = [path, shared / f"{path.name}-wal", shared / f"{path.name}-shm"]
                for file in files:
                    file.chmod(0o644)
                    self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o644)

                Database(path, "test").initialize()

                for file in files:
                    self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
                self.assertEqual(stat.S_IMODE(shared.stat().st_mode), 0o755)
                value = writer.execute("SELECT value FROM service_metadata WHERE key = 'data_fixture'").fetchone()[0]
                self.assertEqual(value, "preserved")


if __name__ == "__main__":
    unittest.main()
