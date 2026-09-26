#!/bin/bash
# Builds truefind.zip from the extension folder.
cd "$(dirname "$0")"
rm -rf extension/_metadata truefind.zip
python3 -m zipfile -c truefind.zip extension
ls -la truefind.zip
