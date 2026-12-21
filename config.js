/* ============================================================
 * 网约车业务团队工作台 · Supabase 连接配置
 * ------------------------------------------------------------
 * 部署前只需改下面两处，其它都不用动：
 *   1. supabaseUrl：你的项目 URL（Settings → API → Project URL）
 *   2. supabaseKey：anon public 公钥（Settings → API → anon public）
 *
 * 注意：anon 公钥是设计给前端公开使用的，可以写在这里；
 *       但千万不要把 service_role 密钥写进来（那个拥有管理员权限）。
 *
 * pollMs：自动同步间隔（毫秒）。默认 30000（30 秒）。
 *         想省流量可改大，或改成 0 关闭自动同步、只用「立即刷新」按钮。
 * ============================================================ */
window.__CLOUD_CONFIG__ = {
  supabaseUrl: 'https://slgtlskeclpdwmplaeok.supabase.co',
  supabaseKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNsZ3Rsc2tlY2xwZHdtcGxhZW9rIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc4NDMzNDIsImV4cCI6MjExMzQxOTM0Mn0.hvQswI4eNJRG3SmPSn1CRoxrUf9ROGmzv4dEFsrDytI',
  pollMs: 30000
};
