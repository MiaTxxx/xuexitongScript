import { spawn, spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function buildQrViewerPsScript(stateFilePath, readyFilePath, parentPid) {
    const escapedStatePath = stateFilePath.replace(/'/g, "''");
    const escapedReadyPath = readyFilePath.replace(/'/g, "''");
    return `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class XxtQrWin32 {
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
}
"@
[System.Windows.Forms.Application]::EnableVisualStyles()

$stateFile = '${escapedStatePath}'
$readyFile = '${escapedReadyPath}'
$parentPid = ${Number(parentPid) || 0}

$form = New-Object System.Windows.Forms.Form
$form.Text = '学习通扫码登录'
$form.ClientSize = New-Object System.Drawing.Size(346, 396)
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.ShowInTaskbar = $true
$form.BackColor = [System.Drawing.Color]::White

$titleLbl = New-Object System.Windows.Forms.Label
$titleLbl.Text = '请打开手机「学习通 APP」扫一扫'
$titleLbl.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10.5, [System.Drawing.FontStyle]::Bold)
$titleLbl.ForeColor = [System.Drawing.Color]::FromArgb(30, 41, 59)
$titleLbl.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$titleLbl.Location = New-Object System.Drawing.Point(12, 14)
$titleLbl.Size = New-Object System.Drawing.Size(322, 28)
$form.Controls.Add($titleLbl)

$pic = New-Object System.Windows.Forms.PictureBox
$pic.Location = New-Object System.Drawing.Point(38, 52)
$pic.Size = New-Object System.Drawing.Size(270, 270)
$pic.SizeMode = [System.Windows.Forms.PictureBoxSizeMode]::Zoom
$pic.BackColor = [System.Drawing.Color]::White
$form.Controls.Add($pic)

$statusLbl = New-Object System.Windows.Forms.Label
$statusLbl.Text = '等待扫码...'
$statusLbl.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5)
$statusLbl.ForeColor = [System.Drawing.Color]::FromArgb(22, 163, 74)
$statusLbl.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$statusLbl.Location = New-Object System.Drawing.Point(12, 334)
$statusLbl.Size = New-Object System.Drawing.Size(322, 26)
$form.Controls.Add($statusLbl)

$hintLbl = New-Object System.Windows.Forms.Label
$hintLbl.Text = '登录成功后此窗口将自动关闭（终端按 r 刷新 / x 取消）'
$hintLbl.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.2)
$hintLbl.ForeColor = [System.Drawing.Color]::Gray
$hintLbl.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$hintLbl.Location = New-Object System.Drawing.Point(8, 364)
$hintLbl.Size = New-Object System.Drawing.Size(330, 22)
$form.Controls.Add($hintLbl)

$script:lastRevision = -1
$script:currentBitmap = $null

function Update-FromState {
    if ($parentPid -gt 0) {
        try {
            $null = [System.Diagnostics.Process]::GetProcessById($parentPid)
        } catch {
            $form.Close()
            return
        }
    }
    if (-not (Test-Path $stateFile)) { return }
    try {
        $raw = [System.IO.File]::ReadAllText($stateFile, [System.Text.Encoding]::UTF8)
        if (-not $raw) { return }
        $state = $raw | ConvertFrom-Json
        if ($state.close -eq $true) {
            $form.Close()
            return
        }
        if ($state.statusText) {
            $statusLbl.Text = [string]$state.statusText
            if ($state.expired -eq $true) {
                $statusLbl.ForeColor = [System.Drawing.Color]::FromArgb(217, 119, 6)
            } else {
                $statusLbl.ForeColor = [System.Drawing.Color]::FromArgb(22, 163, 74)
            }
        }
        if ($state.imagePath -and ($state.imageRevision -ne $script:lastRevision) -and (Test-Path $state.imagePath)) {
            $bytes = [System.IO.File]::ReadAllBytes($state.imagePath)
            $ms = New-Object System.IO.MemoryStream(,$bytes)
            $img = [System.Drawing.Image]::FromStream($ms)
            $bmp = New-Object System.Drawing.Bitmap($img)
            $img.Dispose()
            $ms.Dispose()
            $old = $script:currentBitmap
            $pic.Image = $bmp
            $script:currentBitmap = $bmp
            if ($old) { $old.Dispose() }
            $script:lastRevision = $state.imageRevision
        }
    } catch {
        # ignore transient read while node writes file
    }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 200
$timer.Add_Tick({ Update-FromState })
$form.Add_Shown({
    Update-FromState
    # 关键修复：父进程以 windowsHide/SW_HIDE 启动 powershell 时，首窗体默认继承 SW_HIDE 不可见
    # 必须显式调用 Win32 ShowWindow(SW_SHOW=5) + SetWindowPos(HWND_TOPMOST) 让二维码窗体真实显示到屏幕最前
    [void][XxtQrWin32]::ShowWindow($form.Handle, 5)
    [void][XxtQrWin32]::SetWindowPos($form.Handle, [IntPtr](-1), 0, 0, 0, 0, 0x0043)
    [void][XxtQrWin32]::SetForegroundWindow($form.Handle)
    $form.BringToFront()
    $form.Activate()
    $vis = [XxtQrWin32]::IsWindowVisible($form.Handle)
    $iw = if ($script:currentBitmap) { $script:currentBitmap.Width } else { 0 }
    $ih = if ($script:currentBitmap) { $script:currentBitmap.Height } else { 0 }
    try {
        [System.IO.File]::WriteAllText($readyFile, (@{ visible = $vis; width = $iw; height = $ih } | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
    $timer.Start()
})
$form.Add_FormClosing({
    $timer.Stop()
    if ($script:currentBitmap) { $script:currentBitmap.Dispose() }
})

[void][System.Windows.Forms.Application]::Run($form)
`;
}

export class NativeQrViewer {
    constructor(options = {}) {
        this.onUserClosed = typeof options.onUserClosed === 'function' ? options.onUserClosed : () => {};
        const tag = `${process.pid}-${Date.now()}`;
        this.stateFile = join(tmpdir(), `xxt-qr-state-${tag}.json`);
        this.readyFile = join(tmpdir(), `xxt-qr-ready-${tag}.json`);
        this.child = null;
        this.closedByHost = false;
        this.imageRevision = 0;
        this.currentState = {
            imagePath: '',
            imageRevision: 0,
            statusText: '正在加载二维码...',
            expired: false,
            close: false,
        };
    }

    _writeState() {
        try {
            writeFileSync(this.stateFile, JSON.stringify(this.currentState), 'utf8');
        } catch {
            // ignore
        }
    }

    open(imagePath, statusText = '请使用手机学习通 APP 扫一扫') {
        if (process.platform !== 'win32') return false;
        this.closedByHost = false;
        this.imageRevision++;
        this.currentState = {
            imagePath: imagePath || '',
            imageRevision: this.imageRevision,
            statusText,
            expired: false,
            close: false,
        };
        this._writeState();

        if (this.child && !this.child.killed && this.child.exitCode === null) {
            return true;
        }

        const psScript = buildQrViewerPsScript(this.stateFile, this.readyFile, process.pid);
        const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

        this.child = spawn(
            'powershell.exe',
            ['-NoProfile', '-Sta', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
            {
                stdio: 'ignore',
                windowsHide: true,
            },
        );

        this.child.once('exit', () => {
            this.child = null;
            this._cleanupStateFile();
            if (!this.closedByHost) {
                try { this.onUserClosed(); } catch { /* ignore */ }
            }
        });

        this.child.once('error', () => {
            this.child = null;
        });

        return true;
    }

    updateImage(imagePath, statusText = '') {
        this.imageRevision++;
        this.currentState.imagePath = imagePath || this.currentState.imagePath;
        this.currentState.imageRevision = this.imageRevision;
        if (statusText) this.currentState.statusText = statusText;
        this.currentState.expired = false;
        this._writeState();
    }

    updateStatus(statusText, expired = false) {
        this.currentState.statusText = String(statusText || '');
        this.currentState.expired = Boolean(expired);
        this._writeState();
    }

    async close() {
        this.closedByHost = true;
        this.currentState.close = true;
        this._writeState();

        const proc = this.child;
        if (proc && proc.exitCode === null) {
            await new Promise((resolve) => {
                const timer = setTimeout(() => {
                    try {
                        if (process.platform === 'win32' && proc.pid) {
                            spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
                                stdio: 'ignore',
                                windowsHide: true,
                            });
                        } else {
                            proc.kill('SIGKILL');
                        }
                    } catch {
                        // ignore
                    }
                    resolve();
                }, 1500);
                proc.once('exit', () => {
                    clearTimeout(timer);
                    resolve();
                });
            });
        }
        this.child = null;
        this._cleanupStateFile();
    }

    _cleanupStateFile() {
        try {
            if (existsSync(this.stateFile)) rmSync(this.stateFile, { force: true });
            if (existsSync(this.readyFile)) rmSync(this.readyFile, { force: true });
        } catch {
            // ignore
        }
    }
}
