import argparse
import json
import logging
import signal
from .client import runtime_info
from .config import Limits, Settings
from .errors import WorkerError
from .supervisor import Supervisor


def main():
    parser = argparse.ArgumentParser(description="Digital Tart CPU image worker")
    parser.add_argument("--check", action="store_true", help="check installed decoders without starting a worker")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.check:
        decoders, runtime = runtime_info(Limits())
        print(json.dumps({"decoders": decoders, "runtime": runtime}, ensure_ascii=False, indent=2))
        return 0
    try:
        supervisor = Supervisor(Settings.from_env())
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: supervisor.stopping.set())
        supervisor.run()
        return 0
    except WorkerError as error:
        logging.error("%s", error.code)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
