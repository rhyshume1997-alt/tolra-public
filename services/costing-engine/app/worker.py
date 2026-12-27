"""Private, single-drawing worker. Only emit parser JSON, never native diagnostics or input bytes."""
import json
import os
import sys


def main():
    if sys.platform == "linux":
        import resource
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_AS, (3 * 1024**3, 3 * 1024**3))
    # OCCT may print messages containing STEP data on the native stdout fd.
    with os.fdopen(os.dup(1), "w") as output:
        os.dup2(2, 1)
        if sys.argv[1] == "step":
            from .geometry import parse_step as parse
        else:
            from .ocr import ocr_pdf as parse
        json.dump(parse(sys.stdin.buffer.read()), output, allow_nan=False)


if __name__ == "__main__":
    main()
