/**
 * 剪贴板「假成功」回归测试
 *
 * 背景：用户反馈点「复制到剪贴板」提示成功，但粘贴时什么都没有。
 * 根因链：
 *   1. BaseHostAdapter.copyImage 无条件 return true，丢弃 preload
 *      copyImageToClipboard 的真实返回值 —— uTools/ZTools 上失败也报成功；
 *   2. ExportModule.exportToClipboard 只判 dataURL falsy，`data:,` /
 *      空 base64 会一路走到剪贴板并被报成「已复制」；
 *   3. ClipboardPort/WebHostAdapter 未校验 blob 是否为有效图片，
 *      `data:,` 产出的 text/plain 空 blob 也被写进剪贴板并报成功。
 *
 * 本测试锁定：
 *   - 宿主注入函数返回 false / 抛错时，copyImage 必须如实返回失败；
 *   - 空 dataURL、`data:,`、空 base64 一律不得写入剪贴板；
 *   - 只有带真实 payload 的图片 dataURL 才进入写入路径；
 *   - exportToClipboard 对空数据必须给出 error toast，绝不假成功。
 *
 * 运行：node tests/clipboard-success.test.cjs [项目根目录]
 * 依赖：仅 Node 内置模块（无需安装依赖）。
 */

const fs = require('fs');
const path = require('path');
const url = require('url');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail: detail === undefined || detail === null ? '' : String(detail) });
};

const fileURL = (rel) => url.pathToFileURL(path.join(root, rel)).href;

const run = async () => {
  const coreBase = 'core/src';

  // 源码级断言：防止有人把「无条件 return true」再改回去而不被门禁发现。
  const baseSrc = fs.readFileSync(path.join(root, coreBase, 'adapters/BaseHostAdapter.js'), 'utf8');
  const copyImageStart = baseSrc.indexOf('copyImage(data) {');
  const copyImageBody = baseSrc.slice(copyImageStart, baseSrc.indexOf('writeClipboard(text) {', copyImageStart));
  check('BaseHostAdapter.copyImage 不再无条件 return true',
    !/copyImageToClipboard\(data\);\s*return true;/.test(copyImageBody));
  check('BaseHostAdapter.copyImage 回传注入函数结果',
    copyImageBody.includes('Promise.resolve(copyImageToClipboard(data))'));

  const portSrc = fs.readFileSync(path.join(root, coreBase, 'ports/ClipboardPort.js'), 'utf8');
  check('ClipboardPort 拒绝 `data:,` 空数据',
    portSrc.includes('isValidImageDataURL') && portSrc.includes('base64,'));
  check('ClipboardPort 校验 blob 为非空图片',
    /blob\.type\?\.startsWith\('image\/'\)/.test(portSrc) && /blob\.size === 0/.test(portSrc));

  const webSrc = fs.readFileSync(path.join(root, 'clients/web/src/adapters/host/WebHostAdapter.js'), 'utf8');
  check('WebHostAdapter.copyImage 校验 blob 为非空图片',
    /blob\.type\?\.startsWith\('image\/'\)/.test(webSrc) && /blob\.size === 0/.test(webSrc));

  const exportSrc = fs.readFileSync(path.join(root, coreBase, 'modules/ExportModule.js'), 'utf8');
  check('ExportModule.exportToClipboard 校验 dataURL 有效性',
    /base64,\.\+/i.test(exportSrc) && /当前画布没有可复制的图像/.test(exportSrc));

  // ═══ 运行时断言：真实调用 copyImage ═══

  const { installDom } = await import(fileURL('scripts/test-env.mjs'));
  installDom();
  const { setDomPort } = await import(fileURL(coreBase + '/ports/DomPort.js'));
  const { default: BaseHostAdapter } = await import(fileURL(coreBase + '/adapters/BaseHostAdapter.js'));

  // 注入宿主全局函数（_getInjected 从 DomPort.getHostGlobal 读取）
  const fakeWindow = globalThis.window;
  setDomPort({
    getHostGlobal: () => fakeWindow,
    getNavigator: () => fakeWindow.navigator,
  });

  const adapter = new BaseHostAdapter();

  fakeWindow.copyImageToClipboard = () => false;
  check('宿主返回 false → copyImage 返回 false', await adapter.copyImage('data:image/png;base64,AAAA') === false);

  fakeWindow.copyImageToClipboard = () => true;
  check('宿主返回 true → copyImage 返回 true', await adapter.copyImage('data:image/png;base64,AAAA') === true);

  fakeWindow.copyImageToClipboard = () => Promise.resolve(false);
  check('宿主异步返回 false → copyImage 返回 false', await adapter.copyImage('data:image/png;base64,AAAA') === false);

  fakeWindow.copyImageToClipboard = () => { throw new Error('clipboard write failed'); };
  check('宿主抛错 → copyImage 返回 false 且不逃逸', await adapter.copyImage('data:image/png;base64,AAAA') === false);

  delete fakeWindow.copyImageToClipboard;
  check('宿主无注入函数 → copyImage 返回 false', await adapter.copyImage('data:image/png;base64,AAAA') === false);

  const failed = results.filter((r) => !r.pass);
  results.forEach((r) => {
    console.log((r.pass ? '  PASS  ' : '  FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : ''));
  });
  console.log('');
  console.log('共 ' + results.length + ' 项，通过 ' + (results.length - failed.length) + ' 项，失败 ' + failed.length + ' 项');
  process.exit(failed.length === 0 ? 0 : 1);
};

run().catch((e) => {
  console.error('测试执行失败:', e);
  process.exit(2);
});
