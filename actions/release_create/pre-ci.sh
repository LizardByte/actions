#!/bin/bash

set -euo pipefail

mkdir -p dist

# Give each matrix job and retry distinct file contents for VirusTotal.
fixture_id=$(uuidgen)
cat > dist/dummy-binary <<EOF
#!/bin/bash
# Test fixture ${fixture_id}
echo "This is a dummy binary for VirusTotal testing"
EOF

# Make it executable
chmod +x dist/dummy-binary

# Validate the binary file was created successfully
if [[ -f "dist/dummy-binary" && -x "dist/dummy-binary" ]]; then
    echo "Valid dummy binary created at dist/dummy-binary"
    echo "File size: $(stat -c%s dist/dummy-binary) bytes"
    echo "File type: $(file dist/dummy-binary)"
else
    echo "Error: Failed to create valid dummy binary" >&2
    exit 1
fi
