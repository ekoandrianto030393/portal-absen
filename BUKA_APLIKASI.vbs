Set WshShell = CreateObject("WScript.Shell")
Set objFSO = CreateObject("Scripting.FileSystemObject")
strDir = objFSO.GetParentFolderName(WScript.ScriptFullName)

' Cek apakah port 3001 sudah berjalan
intReturn = WshShell.Run("cmd.exe /c netstat -ano | findstr :3001 | findstr LISTENING", 0, True)

If intReturn <> 0 Then
    ' Jalankan Python TTS Fallback secara tersembunyi jika ada venv
    If objFSO.FileExists(strDir & "\venv\Scripts\activate.bat") Then
        WshShell.Run "cmd.exe /c cd /d """ & strDir & """ && venv\Scripts\activate.bat && python tts_server.py", 0, False
    End If

    ' Jalankan Server Node.js dengan auto-restart loop secara tersembunyi (tanpa jendela hitam CMD)
    WshShell.Run "cmd.exe /c cd /d """ & strDir & """ && for /L %i in (1,0,2) do (node server.js & timeout /t 3 >nul)", 0, False

    ' Tunggu 2 detik agar server siap menerima koneksi
    WScript.Sleep 2500
End If

' Otomatis buka Dashboard di Browser Default
WshShell.Run "http://localhost:3001/dashboard.html"
