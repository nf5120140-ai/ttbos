// ============================================================
// תתבוס — "גשר" טביעת אצבע לקורא Windows Hello (למשל Homefish USB)
//
// קורא כזה לא נותן גישה לטביעות עצמן — רק ל-Windows Hello. לכן:
//   • את האצבעות רושמים ב-Windows (הגדרות ← חשבונות ← אפשרויות כניסה ← טביעת אצבע).
//   • הגשר מבקש מ-Windows לזהות את האצבע (WinBioIdentify) ומקבל בחזרה
//     "איזה משתמש Windows + איזו אצבע". זה המפתח ששומרים אצל המוכר בתתבוס
//     (במקום תבנית ביומטרית) — לא נשמר שום מידע ביומטרי מחוץ למחשב.
//   • הגשר רץ ברקע כ-SYSTEM (משימה מתוזמנת) — רק כך Windows נותן לו
//     את הקורא בזמן שהקופה (Chrome) פתוחה במסך מלא.
//
// הפרוטוקול זהה לזה שמתועד ב-fp.js, כך ששאר האפליקציה לא יודעת איזה קורא מחובר.
// שגיאות חוזרות כקודים באנגלית (NO_MATCH, TIMEOUT...) ומתורגמות ב-fp.js.
// ============================================================
import { makeZip } from './kioskFiles.js'

const crlf = (s) => s.replace(/\r?\n/g, '\r\n')

const bridgePs1 = (origin) =>
  crlf(`# Tatbus fingerprint bridge for Windows Hello readers.
# Listens on http://127.0.0.1:17575 . Run as SYSTEM (install-fp-bridge.bat does it).
param([string]$Origin = '${origin}', [int]$Port = 17575)

$src = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public static class TatbusFp {
  const uint FINGERPRINT = 0x00000008;
  const uint POOL_SYSTEM = 1;
  const uint ID_TYPE_SID = 3;

  [DllImport("winbio.dll")] static extern int WinBioOpenSession(uint factor, uint pool, uint flags, IntPtr units, IntPtr unitCount, IntPtr db, out IntPtr session);
  [DllImport("winbio.dll")] static extern int WinBioCloseSession(IntPtr session);
  [DllImport("winbio.dll")] static extern int WinBioCancel(IntPtr session);
  [DllImport("winbio.dll")] static extern int WinBioIdentify(IntPtr session, out uint unitId, IntPtr identity, out byte subFactor, out uint rejectDetail);
  [DllImport("winbio.dll")] static extern int WinBioAcquireFocus();
  [DllImport("winbio.dll")] static extern int WinBioReleaseFocus();
  [DllImport("winbio.dll")] static extern int WinBioEnumBiometricUnits(uint factor, out IntPtr schemas, out IntPtr count);
  [DllImport("winbio.dll")] static extern int WinBioFree(IntPtr p);

  static string allowedOrigin = "";
  static readonly object bioLock = new object();
  static Dictionary<string, string> keyToUser = new Dictionary<string, string>();
  static JavaScriptSerializer json = new JavaScriptSerializer();
  static StreamWriter log;

  static void Log(string s) {
    try { lock (json) { log.WriteLine(DateTime.Now.ToString("s") + " " + s); log.Flush(); } } catch {}
  }

  static int UnitCount() {
    try {
      IntPtr schemas, count;
      int hr = WinBioEnumBiometricUnits(FINGERPRINT, out schemas, out count);
      if (hr != 0) return 0;
      if (schemas != IntPtr.Zero) WinBioFree(schemas);
      return (int)count.ToInt64();
    } catch { return 0; }
  }

  // Waits for a finger; returns "SID:subfactor" or throws with an error code.
  static string Identify(int timeoutMs) {
    lock (bioLock) {
      IntPtr session;
      int hr;
      try { hr = WinBioOpenSession(FINGERPRINT, POOL_SYSTEM, 0, IntPtr.Zero, IntPtr.Zero, new IntPtr(1), out session); }
      catch { throw new Exception("NO_DEVICE"); }
      if (hr != 0) throw new Exception("NO_DEVICE");
      bool focus = WinBioAcquireFocus() == 0;
      IntPtr identity = Marshal.AllocHGlobal(128);
      try {
        for (int i = 0; i < 128; i++) Marshal.WriteByte(identity, i, 0);
        uint unit = 0, reject = 0; byte sub = 0; int res = -1;
        var t = new Thread(() => { res = WinBioIdentify(session, out unit, identity, out sub, out reject); });
        t.IsBackground = true;
        t.Start();
        if (!t.Join(timeoutMs)) { WinBioCancel(session); t.Join(3000); throw new Exception("TIMEOUT"); }
        uint ures = unchecked((uint)res);
        if (ures == 0x80098004) throw new Exception("TIMEOUT");      // canceled
        if (ures == 0x80098003 || ures == 0x80098005) throw new Exception("NO_MATCH");
        if (ures == 0x80098008) throw new Exception("BAD_CAPTURE");
        if (res != 0) throw new Exception("ERROR_0x" + ures.ToString("X8"));
        uint type = (uint)Marshal.ReadInt32(identity, 0);
        if (type != ID_TYPE_SID) throw new Exception("NO_MATCH");
        int size = Marshal.ReadInt32(identity, 4);
        if (size <= 0 || size > 68) throw new Exception("NO_MATCH");
        byte[] sid = new byte[size];
        Marshal.Copy(IntPtr.Add(identity, 8), sid, 0, size);
        string sidStr = new SecurityIdentifier(sid, 0).Value;
        return "winhello:" + sidStr + ":" + sub.ToString();
      } finally {
        Marshal.FreeHGlobal(identity);
        if (focus) WinBioReleaseFocus();
        WinBioCloseSession(session);
      }
    }
  }

  static object Handle(string method, string path, string body) {
    var req = string.IsNullOrEmpty(body) ? new Dictionary<string, object>() : json.Deserialize<Dictionary<string, object>>(body);
    if (path == "/status") {
      int n = UnitCount();
      return new Dictionary<string, object> { { "ready", n > 0 }, { "device", "Windows Hello" }, { "mode", "winhello" }, { "units", n }, { "system", WindowsIdentity.GetCurrent().IsSystem } };
    }
    if (path == "/load" && method == "POST") {
      var map = new Dictionary<string, string>();
      object usersObj;
      if (req.TryGetValue("users", out usersObj) && usersObj is System.Collections.ArrayList) {
        foreach (var uo in (System.Collections.ArrayList)usersObj) {
          var u = uo as Dictionary<string, object>;
          if (u == null || !u.ContainsKey("id") || !u.ContainsKey("templates")) continue;
          var tl = u["templates"] as System.Collections.ArrayList;
          if (tl == null) continue;
          foreach (var k in tl) if (k is string) map[(string)k] = Convert.ToString(u["id"]);
        }
      }
      keyToUser = map;
      return new Dictionary<string, object> { { "ok", true }, { "count", map.Count } };
    }
    if ((path == "/identify" || path == "/enroll") && method == "POST") {
      int timeout = path == "/enroll" ? 30000 : 15000;
      object to;
      if (req.TryGetValue("timeoutMs", out to)) { try { timeout = Math.Max(3000, Math.Min(60000, Convert.ToInt32(to))); } catch {} }
      string key = Identify(timeout);
      string owner;
      bool known = keyToUser.TryGetValue(key, out owner);
      if (path == "/identify") {
        if (!known) throw new Exception("NOT_LINKED");
        return new Dictionary<string, object> { { "userId", owner }, { "score", 100 } };
      }
      object forUser;
      req.TryGetValue("userId", out forUser);
      if (known && (forUser == null || Convert.ToString(forUser) != owner)) throw new Exception("DUPLICATE");
      return new Dictionary<string, object> { { "template", key } };
    }
    throw new Exception("NOT_FOUND");
  }

  static void Serve(TcpClient client) {
    using (client) {
      try {
        client.ReceiveTimeout = 5000;
        var stream = client.GetStream();
        var reader = new StreamReader(stream, Encoding.UTF8);
        string first = reader.ReadLine();
        if (string.IsNullOrEmpty(first)) return;
        string[] parts = first.Split(' ');
        string method = parts[0], path = parts.Length > 1 ? parts[1].Split('?')[0] : "/";
        int len = 0; string origin = null; string line;
        while (!string.IsNullOrEmpty(line = reader.ReadLine())) {
          int c = line.IndexOf(':');
          if (c < 0) continue;
          string h = line.Substring(0, c).Trim().ToLowerInvariant(), v = line.Substring(c + 1).Trim();
          if (h == "content-length") int.TryParse(v, out len);
          if (h == "origin") origin = v;
        }
        string body = "";
        if (len > 0) { char[] buf = new char[len]; int got = 0; while (got < len) { int r = reader.Read(buf, got, len - got); if (r <= 0) break; got += r; } body = new string(buf, 0, got); }

        bool originOk = origin == null || allowedOrigin == "" || string.Equals(origin.TrimEnd('/'), allowedOrigin, StringComparison.OrdinalIgnoreCase)
          || origin.StartsWith("http://localhost") || origin.StartsWith("http://127.0.0.1");
        int status = 200; string payload;
        if (method == "OPTIONS") payload = "";
        else if (!originOk) { status = 403; payload = "{\\"error\\":\\"FORBIDDEN\\"}"; }
        else if (origin == null && path != "/status") { status = 403; payload = "{\\"error\\":\\"FORBIDDEN\\"}"; }
        else {
          try { payload = json.Serialize(Handle(method, path, body)); }
          catch (Exception e) { payload = json.Serialize(new Dictionary<string, object> { { "error", e.Message } }); if (e.Message.StartsWith("ERROR")) Log(path + " " + e.Message); }
        }
        byte[] data = Encoding.UTF8.GetBytes(payload);
        var head = new StringBuilder();
        head.Append("HTTP/1.1 " + status + (status == 200 ? " OK" : " Forbidden") + "\\r\\n");
        if (originOk && origin != null) head.Append("Access-Control-Allow-Origin: " + origin + "\\r\\nVary: Origin\\r\\n");
        head.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS\\r\\n");
        head.Append("Access-Control-Allow-Headers: Content-Type\\r\\n");
        head.Append("Access-Control-Allow-Private-Network: true\\r\\n");
        head.Append("Access-Control-Allow-Local-Network: true\\r\\n");
        head.Append("Content-Type: application/json; charset=utf-8\\r\\n");
        head.Append("Content-Length: " + data.Length + "\\r\\nConnection: close\\r\\n\\r\\n");
        byte[] hb = Encoding.ASCII.GetBytes(head.ToString());
        stream.Write(hb, 0, hb.Length);
        stream.Write(data, 0, data.Length);
        stream.Flush();
      } catch (Exception e) { Log("serve: " + e.Message); }
    }
  }

  public static void Run(string origin, int port, string logPath) {
    allowedOrigin = (origin ?? "").TrimEnd('/');
    log = new StreamWriter(logPath, true, Encoding.UTF8);
    Log("start origin=" + allowedOrigin + " system=" + WindowsIdentity.GetCurrent().IsSystem + " units=" + UnitCount());
    var listener = new TcpListener(IPAddress.Loopback, port);
    listener.Start();
    while (true) {
      TcpClient c = listener.AcceptTcpClient();
      ThreadPool.QueueUserWorkItem(_ => Serve(c));
    }
  }
}
'@

Add-Type -TypeDefinition $src -ReferencedAssemblies System.Web.Extensions
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
[TatbusFp]::Run($Origin, $Port, (Join-Path $dir 'bridge.log'))
`)

const installPs1 = (origin) =>
  crlf(`# Installs the Tatbus fingerprint bridge as a SYSTEM task that starts with Windows.
$ErrorActionPreference = 'Stop'
$origin = '${origin}'
$dest = Join-Path $env:ProgramData 'TatbusFP'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'tatbus-fp-bridge.ps1') $dest
$script = Join-Path $dest 'tatbus-fp-bridge.ps1'

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $script + '" -Origin ' + $origin)
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName 'TatbusFingerprintBridge' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

# Let the register page talk to the bridge on this computer without a permission popup (Chrome policy).
$pol = 'HKLM:\\SOFTWARE\\Policies\\Google\\Chrome\\LocalNetworkAccessAllowedForUrls'
New-Item -Force -Path $pol | Out-Null
Set-ItemProperty -Path $pol -Name '1' -Value $origin

Stop-ScheduledTask -TaskName 'TatbusFingerprintBridge' -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName 'TatbusFingerprintBridge'
Start-Sleep -Seconds 4
try {
  $s = Invoke-RestMethod -Uri 'http://127.0.0.1:17575/status' -TimeoutSec 5
  if ($s.ready) { Write-Host 'OK - fingerprint bridge is running, reader found.' -ForegroundColor Green }
  else { Write-Host 'Bridge is running, but NO fingerprint reader was found. Plug it in and set it up in Windows Hello.' -ForegroundColor Yellow }
} catch { Write-Host ('Bridge did not answer yet. Log: ' + (Join-Path $dest 'bridge.log')) -ForegroundColor Yellow }
`)

const uninstallPs1 = crlf(`Unregister-ScheduledTask -TaskName 'TatbusFingerprintBridge' -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*tatbus-fp-bridge*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Remove-ItemProperty -Path 'HKLM:\\SOFTWARE\\Policies\\Google\\Chrome\\LocalNetworkAccessAllowedForUrls' -Name '1' -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force (Join-Path $env:ProgramData 'TatbusFP') -ErrorAction SilentlyContinue
Write-Host 'Fingerprint bridge removed.'
`)

const elevateBat = (ps1) =>
  crlf(`@echo off
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0${ps1}"
pause
`)

const readme = crlf(`TATBUS - FINGERPRINT READER (Windows Hello USB reader)
=====================================================
1. Plug the reader into the register computer.
2. Sign in to Windows as the REGISTER user (before locking it with lock-kiosk,
   or unlock first). Settings > Accounts > Sign-in options > Fingerprint:
   set up a PIN if asked, then add a finger for each seller
   ("Add another finger"). Windows allows up to 10 fingers per Windows user.
   More sellers? Create another Windows user and add their fingers there.
3. Extract ALL files from this zip into one folder, double-click
   install-fp-bridge.bat and type the ADMIN password. It should say OK.
4. In Tatbus: Settings > users > edit a seller > "+ link finger" and put
   that seller's finger on the reader once. Save. Repeat for each seller.

From now on: "Fingerprint login" on the login screen and "Fingerprint" in
staff-price approval appear automatically.
Remove: uninstall-fp-bridge.bat (as admin). Log: C:\\ProgramData\\TatbusFP\\bridge.log
No fingerprint data leaves the computer: Tatbus only stores which Windows
user + which finger was matched.
`)

export function fpBridgeFiles(origin = location.origin) {
  const o = origin.replace(/\/$/, '')
  return [
    { name: 'install-fp-bridge.bat', data: elevateBat('install-fp-bridge.ps1') },
    { name: 'install-fp-bridge.ps1', data: installPs1(o) },
    { name: 'tatbus-fp-bridge.ps1', data: bridgePs1(o) },
    { name: 'uninstall-fp-bridge.bat', data: elevateBat('uninstall-fp-bridge.ps1') },
    { name: 'uninstall-fp-bridge.ps1', data: uninstallPs1 },
    { name: 'README.txt', data: readme },
  ]
}

export function downloadFpBridgeZip() {
  const blob = makeZip(fpBridgeFiles())
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'tatbus-fingerprint.zip'
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    URL.revokeObjectURL(a.href)
    a.remove()
  }, 1000)
}
