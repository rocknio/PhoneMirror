import type { LocaleCode } from '../i18n'

/**
 * Translates raw Go Core / Electron IPC / ADB error strings into concise, human-readable guidance.
 */
export function formatFriendlyError(raw: string, locale: LocaleCode): string {
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^CoreAPIError:\s*/i, '')
    .trim()

  const lower = cleaned.toLowerCase()
  const zh = locale === 'zh-CN'

  if (lower.includes('no route to host')) {
    return zh
      ? '无法访问手机局域网地址（可能被系统「本地网络」权限拦截或不在同一 Wi-Fi）。请确认电脑和手机在同一局域网，或尝试在终端重启 ADB 服务。'
      : 'Cannot reach the phone on LAN (may be blocked by macOS Local Network privacy or different Wi-Fi). Verify both are on the same network or restart ADB.'
  }
  if (lower.includes('connection refused')) {
    return zh
      ? '连接被手机拒绝：无线调试端口可能已变更，请在手机「无线调试」页面核对最新端口号。'
      : 'Connection refused: the wireless debugging port may have changed. Check the latest port in Developer Options → Wireless debugging.'
  }
  if (lower.includes('unauthorized')) {
    return zh
      ? '手机尚未授权此电脑进行调试，请在手机屏幕上点击「允许 USB 调试」。'
      : 'Device has not authorized this computer yet. Tap Allow on the USB debugging prompt on your phone.'
  }
  if (lower.includes('offline')) {
    return zh
      ? '设备当前离线，请重新插拔数据线或在手机上重新开关 USB 调试。'
      : 'Device is offline. Reconnect the USB cable or toggle USB debugging on your phone.'
  }
  if (lower.includes('wrong password') || lower.includes('pair') && lower.includes('failed')) {
    return zh
      ? '无线配对失败：请确认 6 位配对码与配对端口无误，且手机配对弹窗未关闭。'
      : 'Wireless pairing failed: verify the 6-digit code and pairing port while keeping the phone pairing dialog open.'
  }
  if (lower.includes('install_failed_update_incompatible')) {
    return zh
      ? '安装包签名与手机上已安装的同名应用冲突，请先卸载旧版后再拖入安装。'
      : 'APK signature conflicts with an existing installed version. Uninstall the existing app first.'
  }
  if (lower.includes('install_failed_user_restricted')) {
    return zh
      ? '手机拦截了 USB 安装，请在开发者选项中开启「USB 安装」或「通过 USB 安装应用」。'
      : 'USB app installation is blocked by device policy. Enable "Install via USB" in Developer Options.'
  }
  if (lower.includes('scrcpy-server.jar')) {
    return zh
      ? '缺少镜像服务组件（scrcpy-server.jar），请运行依赖拉取脚本或重新安装应用。'
      : 'Mirror server component (scrcpy-server.jar) is missing. Run dependency setup or reinstall PhoneMirror.'
  }

  return cleaned || (zh ? '操作失败，请重试' : 'Operation failed, please retry')
}
