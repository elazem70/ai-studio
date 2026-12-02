#!/bin/bash
# Combine the split PC package parts (AI-Studio-v*.tar.gz.NN.part)
# into one archive. Download ALL parts + this file into ONE folder, then:
# bash combine-pc.sh
cat AI-Studio-v*.tar.gz.*.part > AI-Studio-PC-Combined.tar.gz && echo "Done: AI-Studio-PC-Combined.tar.gz — extract it, then run START-MAC-LINUX.sh"
