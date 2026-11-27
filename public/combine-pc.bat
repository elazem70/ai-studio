@echo off
rem Combine the split PC package parts (AI-Studio-v*.tar.gz.NN.part)
rem into one archive. Download ALL parts + this file into ONE folder,
rem then double-click this file.
copy /b AI-Studio-v*.tar.gz.*.part AI-Studio-PC-Combined.tar.gz
echo Done: AI-Studio-PC-Combined.tar.gz
echo Extract it with 7-Zip or WinRAR, then run START-WINDOWS.bat
pause
