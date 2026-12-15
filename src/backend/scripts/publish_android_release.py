import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fitness_server.updates.publish import main


if __name__ == "__main__":
    main()
