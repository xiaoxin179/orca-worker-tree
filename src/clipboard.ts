import { execFile } from 'node:child_process'
import { win32 } from 'node:path'

// The command is constant. The reference goes through stdin, never through a PowerShell argument.
const script = "$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);" +
  "Set-Clipboard -Value ([Console]::In.ReadToEnd())"

export function writeWindowsClipboard(text: string, signal?: AbortSignal, run = execFile): Promise<void> {
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  if (process.platform !== 'win32' || !win32.isAbsolute(root) || signal?.aborted ||
    !text || Buffer.byteLength(text, 'utf8') > 4096) return Promise.reject(new Error('clipboard_unavailable'))
  const executable = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve, reject) => {
    const unavailable = () => reject(new Error('clipboard_unavailable'))
    const child = run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      shell: false, windowsHide: true, timeout: 4000, maxBuffer: 16384, signal,
    }, (error) => error ? unavailable() : resolve())
    if (!child.stdin) { unavailable(); return }
    child.stdin.on('error', unavailable)
    child.stdin.end(text, 'utf8')
  })
}

