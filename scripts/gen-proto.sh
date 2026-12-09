#!/usr/bin/env bash
# Regenerate the Python client stubs for the pi service from proto/pi/v1/pi.proto.
# (The TypeScript server loads the .proto at runtime; Rust generates its client in build.rs.)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/backend/python/pi_ml_research/pi_grpc"
cd "$ROOT/backend/python"
uv run python -m grpc_tools.protoc -I "$ROOT/proto" --python_out="$OUT" --pyi_out="$OUT" --grpc_python_out="$OUT" pi/v1/pi.proto
# protoc writes absolute imports (`from pi.v1 import pi_pb2`); make them package-relative.
mv "$OUT/pi/v1/pi_pb2.py" "$OUT/pi/v1/pi_pb2.pyi" "$OUT/pi/v1/pi_pb2_grpc.py" "$OUT/"
rm -rf "$OUT/pi"
sed -i.bak 's/^from pi\.v1 import pi_pb2 as/from . import pi_pb2 as/' "$OUT/pi_pb2_grpc.py" && rm -f "$OUT/pi_pb2_grpc.py.bak"
echo "generated $OUT"
