'use strict';

const STORAGE_KEY = 'myapps.v1';
const SETTINGS_KEY = 'myapps.settings.v1';
const THUMB_MAX = 800; // プレビュー画像を縮小するときの最大の幅・高さ(px)
const SELF_REPO_NAME = 'my-apps'; // このアプリ自身のリポジトリ。取り込み候補にもタイルにも出さない

const STATUSES = {
  developing: '開発中',
  done: '完成',
  paused: '休止中',
};

// ダウンロードできるファイル。並び順がタイルに出す順（先頭ほど優先）。
// needsName が付いた形式は中身の OS が拡張子では分からないので、ファイル名に OS 名があるものだけ扱う
const PACKAGE_TYPES = [
  { os: 'windows', ext: '.exe' },
  { os: 'windows', ext: '.msi' },
  { os: 'windows', ext: '.msix' },
  { os: 'windows', ext: '.msixbundle' },
  { os: 'windows', ext: '.zip', needsName: true },
  { os: 'linux', ext: '.appimage', label: '.AppImage' },
  { os: 'linux', ext: '.deb' },
  { os: 'linux', ext: '.rpm' },
  { os: 'linux', ext: '.flatpak' },
  { os: 'linux', ext: '.snap' },
  { os: 'linux', ext: '.tar.gz', needsName: true },
  { os: 'linux', ext: '.tgz', needsName: true },
  { os: 'linux', ext: '.tar.xz', needsName: true },
  { os: 'linux', ext: '.zip', needsName: true },
];

const OS_LABELS = { windows: 'Windows', linux: 'Linux' };
// 「darwin」を Windows と間違えないよう、win は単語の区切りで見る
const OS_NAMES = { windows: /(^|[^a-z])win(dows)?(32|64)?([^a-z]|$)/i, linux: /linux/i };

const state = {
  apps: [],
  query: '',
  status: '',
  tag: '',
  sort: 'updated',
  editingId: null,
  draftImage: '',
};

const $ = (selector) => document.querySelector(selector);

const els = {
  count: $('#count'),
  search: $('#search'),
  statusFilter: $('#statusFilter'),
  sort: $('#sort'),
  tagBar: $('#tagBar'),
  grid: $('#grid'),
  empty: $('#empty'),
  emptyText: $('#emptyText'),
  emptyAddBtn: $('#emptyAddBtn'),
  emptyGithubBtn: $('#emptyGithubBtn'),
  emptyClearBtn: $('#emptyClearBtn'),
  addBtn: $('#addBtn'),
  githubBtn: $('#githubBtn'),
  exportBtn: $('#exportBtn'),
  importBtn: $('#importBtn'),
  importFile: $('#importFile'),
  dialog: $('#editDialog'),
  form: $('#editForm'),
  dialogTitle: $('#dialogTitle'),
  imageZone: $('#imageZone'),
  imagePreview: $('#imagePreview'),
  imagePlaceholder: $('#imagePlaceholder'),
  imageInput: $('#imageInput'),
  imagePickBtn: $('#imagePickBtn'),
  imageRemoveBtn: $('#imageRemoveBtn'),
  launchHint: $('#launchHint'),
  formError: $('#formError'),
  deleteBtn: $('#deleteBtn'),
  cancelBtn: $('#cancelBtn'),
  ghDialog: $('#ghDialog'),
  ghForm: $('#ghForm'),
  ghUser: $('#ghUser'),
  ghFetchBtn: $('#ghFetchBtn'),
  ghStatus: $('#ghStatus'),
  ghResult: $('#ghResult'),
  ghUseImage: $('#ghUseImage'),
  ghShowForks: $('#ghShowForks'),
  ghForksLabel: $('#ghForksLabel'),
  ghSelectAll: $('#ghSelectAll'),
  ghSelectNone: $('#ghSelectNone'),
  ghList: $('#ghList'),
  ghError: $('#ghError'),
  ghCancelBtn: $('#ghCancelBtn'),
  ghImportBtn: $('#ghImportBtn'),
  toast: $('#toast'),
};

// ---------- データ ----------

function newId() {
  if (window.crypto?.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function parseTags(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,、，]/);
  const tags = list.map((tag) => String(tag).trim()).filter(Boolean);
  return [...new Set(tags)];
}

function validDate(value) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function safeImage(value) {
  const text = String(value ?? '');
  return text.startsWith('data:image/') ? text : (safeUrl(text) ?? '');
}

function normalizeApp(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim();
  if (!name) return null;
  const now = new Date().toISOString();
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
    name,
    description: String(raw.description ?? '').trim(),
    status: Object.hasOwn(STATUSES, raw.status) ? raw.status : 'developing',
    tags: parseTags(raw.tags),
    // 以前の版の demoUrl / path は起動先として引き継ぐ
    launch: String(raw.launch || raw.demoUrl || raw.path || '').trim(),
    repoUrl: String(raw.repoUrl ?? '').trim(),
    downloads: parseDownloads(raw.downloads),
    image: safeImage(raw.image),
    createdAt: validDate(raw.createdAt) ?? now,
    updatedAt: validDate(raw.updatedAt) ?? now,
  };
}

const isSelfRepoName = (name) => name.toLowerCase() === SELF_REPO_NAME;
const isSelfApp = (app) => isSelfRepoName(repoKey(app.repoUrl)?.split('/')[1] ?? '');

// 取り込み済みのこのアプリ自身は除く（次の保存で消える）
function loadApps() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(data) ? data.map(normalizeApp).filter((app) => app && !isSelfApp(app)) : [];
  } catch {
    return [];
  }
}

// 保存できたときだけ反映する（画像で容量を超えた場合などは false）
function commit(apps) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(apps));
  } catch {
    return false;
  }
  state.apps = apps;
  render();
  if (apps.length > 0) requestPersistentStorage();
  return true;
}

// ブラウザの容量が足りなくなったときに、保存データを自動で消さないよう頼む。
// Chrome / Edge はブックマークの有無などから自動で判断し、Firefox は許可を求める表示を出すので、
// データがあるときだけ、1回の表示につき1回だけ頼む
let persistRequested = false;
async function requestPersistentStorage() {
  if (persistRequested || !navigator.storage?.persist) return;
  persistRequested = true;
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // 頼めなくても通常どおり保存はできる
  }
}

const SAVE_FAILED = '保存できませんでした。ブラウザの保存容量がいっぱいの可能性があります（画像を減らしてください）';

// ---------- URL ----------

// http(s) 以外のURL（javascript: など）はリンクにしない
function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

// 「github.com/...」のようにスキームなしで入力されたら https:// を補う
function completeUrl(value) {
  const text = value.trim();
  if (!text || /^[a-z][a-z\d+.-]*:/i.test(text)) return text;
  return `https://${text}`;
}

// ダウンロードの URL から、OS・形式・（GitHub のリリースなら）版を読み取る。対象外のファイルなら null
function describeDownload(value) {
  const href = safeUrl(value);
  if (!href) return null;
  const { pathname } = new URL(href);
  let file = pathname.split('/').pop();
  let version = pathname.match(/\/releases\/download\/([^/]+)\//)?.[1] ?? '';
  try {
    file = decodeURIComponent(file);
    version = decodeURIComponent(version);
  } catch {
    // 読めない % が入っていても、そのままの名前で判定する
  }
  const order = PACKAGE_TYPES.findIndex(
    ({ os, ext, needsName }) => file.toLowerCase().endsWith(ext) && (!needsName || OS_NAMES[os].test(file)),
  );
  if (order < 0) return null;
  const { os, ext, label = ext } = PACKAGE_TYPES[order];
  const arm = /arm64|aarch64/i.test(file);
  return { url: href, file, version, os, arm, order, label: `${OS_LABELS[os]} ${label}${arm ? ' (ARM)' : ''}` };
}

// 改行区切りの文字列か配列を、ダウンロードできる URL の配列にする（並びは PACKAGE_TYPES の順、ARM 版は後ろ）
function parseDownloads(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/\s+/);
  const found = list.map((item) => describeDownload(completeUrl(String(item)))).filter(Boolean);
  found.sort((a, b) => a.arm - b.arm || a.order - b.order);
  return [...new Set(found.map((item) => item.url))];
}

function viewerOs() {
  if (/windows/i.test(navigator.userAgent)) return 'windows';
  return /linux/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent) ? 'linux' : '';
}

// フォルダが指定されたら中の index.html を開く
function withIndex(path) {
  const trimmed = path.replace(/[\\/]+$/, '');
  return /\.x?html?$/i.test(trimmed) ? trimmed : `${trimmed}/index.html`;
}

// ~/... や /home/... を、この一覧ページと同じ場所の file URL にする
// （WSL のファイルを Windows のブラウザで開いているなら file://wsl.localhost/<ディストリ>/...）
function localFileUrl(path, base) {
  const target = withIndex(path);
  if (!path.startsWith('/') && !path.startsWith('~/')) return new URL(target, base);
  if (base.protocol !== 'file:') return null;

  const pagePath = decodeURIComponent(base.pathname);
  if (path.startsWith('~/')) {
    const home = pagePath.match(/^(.*?\/home\/[^/]+)\//)?.[1];
    return home ? new URL(`file://${base.host}${home}${target.slice(1)}`) : null;
  }
  const prefix = pagePath.match(/^(.*?)\/home\//)?.[1] ?? '';
  return new URL(`file://${base.host}${prefix}${target}`);
}

// ~/ や / で始まるパスなど、index.html をファイルとして開いたときだけ使える起動先
function isLocalPath(value) {
  return /^(~\/|\/|\.{1,2}[\\/]|[a-z]:[\\/]|\\\\|file:)/i.test(String(value ?? '').trim());
}

// modelab:// のような、インストール済みのアプリを起動する独自の URL。
// ブラウザ自身が中身を解釈するもの（javascript: など）は、スクリプトを実行されるおそれがあるので除く
const BROWSER_SCHEMES = ['http:', 'https:', 'file:', 'ftp:', 'ws:', 'wss:', 'javascript:', 'vbscript:', 'data:', 'blob:', 'about:', 'filesystem:', 'view-source:'];

function appUrl(value) {
  const text = String(value ?? '').trim();
  if (!/^[a-z][a-z\d+.-]+:\/\//i.test(text)) return null;
  try {
    const url = new URL(text);
    return BROWSER_SCHEMES.includes(url.protocol) ? null : url.href;
  } catch {
    return null;
  }
}

// 起動先の入力を開けるURL（http / https / file / アプリ独自の URL）に変換する。開けなければ null
function resolveLaunch(value, base = new URL(location.href)) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const app = appUrl(text);
  if (app) return app;
  let url;
  try {
    if (/^(https?|file):\/\//i.test(text)) url = new URL(text);
    else if (/^[a-z]:[\\/]/i.test(text)) url = new URL(`file:///${withIndex(text).replace(/\\/g, '/')}`);
    else if (text.startsWith('\\\\')) url = new URL(`file:${withIndex(text).replace(/\\/g, '/')}`);
    else if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(text)) url = new URL(`http://${text}`);
    else if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(text) && !/\.x?html?$/i.test(text.split('/')[0])) {
      url = new URL(`https://${text}`);
    } else if (/^[a-z][a-z\d+.-]*:/i.test(text)) return null;
    else url = localFileUrl(text, base);
  } catch {
    return null;
  }
  if (!url || !['http:', 'https:', 'file:'].includes(url.protocol)) return null;
  // Web 上（GitHub Pages など）で開いたページからは、ブラウザが file: のリンクを開かせない
  if (url.protocol === 'file:' && base.protocol !== 'file:') return null;
  return url.href;
}

// ---------- 表示 ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'className') el.className = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((child) => child != null && child !== false && child !== ''));
  return el;
}

function visibleApps() {
  const words = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const apps = state.apps.filter((app) => {
    if (state.status && app.status !== state.status) return false;
    if (state.tag && !app.tags.includes(state.tag)) return false;
    const downloads = app.downloads.map((url) => describeDownload(url).label);
    const haystack = [app.name, app.description, app.launch, ...app.tags, ...downloads].join('\n').toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  const sorters = {
    updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    name: (a, b) => a.name.localeCompare(b.name, 'ja'),
  };
  return apps.sort(sorters[state.sort] ?? sorters.updated);
}

function setTag(tag) {
  state.tag = tag && state.tag === tag ? '' : tag;
  render();
}

function tagChip(label, value, count) {
  return h(
    'button',
    { type: 'button', className: 'chip', 'aria-pressed': String(state.tag === value), onclick: () => setTag(value) },
    label,
    count != null && h('span', { className: 'chip__count' }, String(count)),
  );
}

function renderTagBar() {
  const counts = new Map();
  for (const app of state.apps) {
    for (const tag of app.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  // 選択中のタグがどのアプリからも消えたら解除する
  if (state.tag && !counts.has(state.tag)) state.tag = '';

  const tags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'));
  els.tagBar.hidden = tags.length === 0;
  els.tagBar.replaceChildren(tagChip('すべて', '', null), ...tags.map(([tag, n]) => tagChip(tag, tag, n)));
}

// 画像がないときは名前から決めた色のグラデーションに頭文字を出す
function nameHue(name) {
  let hue = 0;
  for (const ch of name) hue = (hue * 31 + ch.codePointAt(0)) % 360;
  return hue;
}

function renderPlaceholder(app) {
  return h(
    'div',
    { className: 'tile__placeholder', style: `--hue: ${nameHue(app.name)}`, 'aria-hidden': 'true' },
    [...app.name][0].toUpperCase(),
  );
}

// GitHub のカード画像（2:1）は端が切れないよう全体を表示する
const isGithubCard = (src) => src.startsWith('https://opengraph.githubassets.com/');

// URL の画像が読み込めなかったとき（オフラインなど）もプレースホルダーにする
function renderThumb(app) {
  if (!app.image) return renderPlaceholder(app);
  return h('img', {
    src: app.image,
    className: isGithubCard(app.image) && 'is-card',
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    onerror: (event) => event.currentTarget.replaceWith(renderPlaceholder(app)),
  });
}

function renderTile(app) {
  const url = resolveLaunch(app.launch);
  const repo = safeUrl(app.repoUrl);
  const native = appUrl(app.launch);
  const downloads = app.downloads.map(describeDownload);
  // 開ける起動先がなければ、見ている OS 向け（なければ先頭）のファイルをダウンロードする
  const main = url ? null : (downloads.find((item) => item.os === viewerOs()) ?? downloads[0]);
  const mainLabel = main && `${main.label} をダウンロード`;
  // 名前のリンクをタイル全体に広げて、どこをクリックしても起動（またはダウンロード）する
  const href = url ?? main?.url;
  const link = href
    ? h(
        'a',
        {
          className: 'tile__link',
          href,
          target: !native && '_blank', // アプリの起動で空のタブを残さない
          rel: 'noopener noreferrer',
          title: main ? `${app.name}: ${mainLabel}` : `${app.name} を起動`,
          // 起動できたかはブラウザから分からないので、開かないときの手順を出しておく
          onclick: native && (() => showToast(`${app.name} を起動します。開かないときは、対応した版をインストールしてください`)),
        },
        app.name,
      )
    : h('button', { type: 'button', className: 'tile__link', title: '起動先を設定', onclick: () => openDialog(app, 'launch') }, app.name);

  return h(
    'article',
    { className: 'tile' },
    h(
      'div',
      { className: 'tile__thumb' },
      renderThumb(app),
      h(
        'span',
        { className: 'tile__overlay', 'aria-hidden': 'true' },
        h('span', { className: 'tile__play' }, url ? '▶ 起動' : main ? `⬇ ${mainLabel}` : app.launch ? 'ローカルでのみ起動できます' : '起動先を設定'),
      ),
    ),
    h('button', { type: 'button', className: 'tile__edit', title: '編集', 'aria-label': `${app.name} を編集`, onclick: () => openDialog(app) }, '✎'),
    h(
      'div',
      { className: 'tile__body' },
      h(
        'div',
        { className: 'tile__title-row' },
        h('h2', { className: 'tile__name' }, link),
        h('span', { className: `status status--${app.status}` }, STATUSES[app.status]),
      ),
      app.description && h('p', { className: 'tile__desc', title: app.description }, app.description),
      downloads.length > 0 &&
        h(
          'div',
          { className: 'tile__downloads' },
          downloads.map((item) =>
            h(
              'a',
              { className: 'download', href: item.url, target: '_blank', rel: 'noopener noreferrer', title: [item.file, item.version].filter(Boolean).join('\n') },
              `⬇ ${item.label}`,
            ),
          ),
          downloads[0].version && h('span', { className: 'tile__version' }, downloads[0].version),
        ),
      (app.tags.length > 0 || repo) &&
        h(
          'div',
          { className: 'tile__foot' },
          h(
            'div',
            { className: 'tile__tags' },
            app.tags.map((tag) =>
              h('button', { type: 'button', className: 'tag', 'aria-pressed': String(state.tag === tag), onclick: () => setTag(tag) }, tag),
            ),
          ),
          repo && h('a', { className: 'tile__repo', href: repo, target: '_blank', rel: 'noopener noreferrer' }, 'リポジトリ ↗'),
        ),
    ),
  );
}

function render() {
  renderTagBar();
  const apps = visibleApps();
  const total = state.apps.length;

  els.count.textContent = apps.length === total ? `${total} 件` : `${apps.length} / ${total} 件`;
  els.grid.replaceChildren(...apps.map(renderTile));

  els.empty.hidden = apps.length > 0;
  els.emptyText.textContent = total === 0 ? 'まだアプリが登録されていません。' : '条件に一致するアプリがありません。';
  els.emptyAddBtn.hidden = total > 0;
  els.emptyGithubBtn.hidden = total > 0;
  els.emptyClearBtn.hidden = total === 0;
}

let toastTimer;
function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 2600);
}

// ---------- プレビュー画像 ----------

// 保存容量を節約するため、縮小して WebP（未対応なら JPEG）の data URL にする
async function toThumbnail(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, THUMB_MAX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const webp = canvas.toDataURL('image/webp', 0.82);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.85);
}

function setDraftImage(src) {
  state.draftImage = src;
  els.imagePreview.hidden = !src;
  els.imagePreview.classList.toggle('is-card', isGithubCard(src));
  if (src) els.imagePreview.src = src;
  else els.imagePreview.removeAttribute('src');
  els.imagePlaceholder.hidden = Boolean(src);
  els.imageRemoveBtn.hidden = !src;
}

async function useImageFile(file) {
  if (!file?.type.startsWith('image/')) {
    showToast('画像ファイルを選んでください');
    return;
  }
  try {
    setDraftImage(await toThumbnail(file));
  } catch {
    showToast('画像を読み込めませんでした');
  }
}

// ---------- 追加・編集 ----------

const field = (name) => els.form.elements.namedItem(name);

function updateLaunchHint() {
  const value = field('launch').value.trim();
  const url = resolveLaunch(value);
  let text = 'URL、modelab:// のようなアプリ独自の URL、またはローカルの HTML ファイル・フォルダのパス（フォルダなら中の index.html を開きます）';
  if (appUrl(value)) {
    text = '→ この URL に対応した、インストール済みのアプリを起動します';
  } else if (value && url) {
    try {
      text = `→ ${decodeURI(url)}`;
    } catch {
      text = `→ ${url}`;
    }
  } else if (value && isLocalPath(value) && location.protocol !== 'file:') {
    text = 'ローカルのパスは、index.html をファイルとして開いたときだけ起動できます（Web 上では http(s) の URL を指定してください）';
  } else if (value) {
    text = 'この形式は開けません（http(s) の URL、アプリ独自の URL（名前://）、~/ や / で始まるパスのどれかにしてください）';
  }
  els.launchHint.textContent = text;
  els.launchHint.classList.toggle('is-error', Boolean(value) && !url);
}

function openDialog(app = null, focusName = 'name') {
  state.editingId = app?.id ?? null;
  els.form.reset();
  els.formError.hidden = true;
  els.dialogTitle.textContent = app ? 'アプリを編集' : 'アプリを追加';
  els.deleteBtn.hidden = !app;
  if (app) {
    for (const key of ['name', 'launch', 'description', 'status', 'repoUrl']) field(key).value = app[key];
    field('tags').value = app.tags.join(', ');
    field('downloads').value = app.downloads.join('\n');
  }
  setDraftImage(app?.image ?? '');
  updateLaunchHint();
  els.dialog.showModal();
  field(focusName).focus();
}

function showFormError(message, input) {
  els.formError.textContent = message;
  els.formError.hidden = false;
  input?.focus();
}

function submitForm(event) {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(els.form));

  if (!data.name.trim()) {
    showFormError('名前を入力してください', field('name'));
    return;
  }
  // ローカルのパスは Web 上では開けないが、ファイルとして開いたときのために保存は許す
  if (data.launch.trim() && !resolveLaunch(data.launch) && !isLocalPath(data.launch)) {
    showFormError('起動先を開ける形式にしてください', field('launch'));
    return;
  }
  const badDownload = data.downloads.split(/\s+/).find((item) => item && !describeDownload(completeUrl(item)));
  if (badDownload) {
    showFormError(`Windows / Linux 用のファイルのURLではありません: ${badDownload}`, field('downloads'));
    return;
  }
  data.repoUrl = completeUrl(data.repoUrl);
  if (data.repoUrl && !safeUrl(data.repoUrl)) {
    showFormError('リポジトリURLは http:// か https:// で始まるURLにしてください', field('repoUrl'));
    return;
  }

  const existing = state.apps.find((app) => app.id === state.editingId);
  const now = new Date().toISOString();
  const app = normalizeApp({
    ...data,
    image: state.draftImage,
    id: existing?.id,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
  const apps = existing ? state.apps.map((item) => (item.id === existing.id ? app : item)) : [...state.apps, app];

  if (!commit(apps)) {
    showFormError(SAVE_FAILED);
    return;
  }
  els.dialog.close();
  showToast(existing ? `「${app.name}」を更新しました` : `「${app.name}」を追加しました`);
}

function deleteEditingApp() {
  const app = state.apps.find((item) => item.id === state.editingId);
  if (!app || !confirm(`「${app.name}」を削除しますか？`)) return;
  if (!commit(state.apps.filter((item) => item.id !== app.id))) {
    showFormError(SAVE_FAILED);
    return;
  }
  els.dialog.close();
  showToast(`「${app.name}」を削除しました`);
}

// ---------- 書き出し・読み込み ----------

function localDateStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function exportApps() {
  const payload = { app: 'my-apps', version: 1, exportedAt: new Date().toISOString(), apps: state.apps };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: `my-apps-${localDateStamp()}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`${state.apps.length} 件を書き出しました`);
}

// 同じ id のアプリは読み込んだ内容で上書きし、それ以外は追加する
async function importApps(file) {
  let list;
  try {
    const data = JSON.parse(await file.text());
    list = Array.isArray(data) ? data : data?.apps;
    if (!Array.isArray(list)) throw new Error('unexpected format');
  } catch {
    showToast('読み込めませんでした。書き出したJSONファイルを選んでください');
    return;
  }

  const byId = new Map(state.apps.map((app) => [app.id, app]));
  let added = 0;
  let updated = 0;
  for (const app of list.map(normalizeApp).filter((item) => item && !isSelfApp(item))) {
    if (byId.has(app.id)) updated++;
    else added++;
    byId.set(app.id, app);
  }
  if (!commit([...byId.values()])) {
    showToast(SAVE_FAILED);
    return;
  }
  showToast(`読み込みました（追加 ${added} 件・上書き ${updated} 件）`);
}

// ---------- GitHub から取り込み ----------

function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') ?? {};
  } catch {
    // 読めなければ初期値を使う
  }
  return {
    githubUser: typeof saved.githubUser === 'string' ? saved.githubUser : '',
    ignoredRepos: Array.isArray(saved.ignoredRepos) ? saved.ignoredRepos.filter((key) => typeof key === 'string') : [],
    useGithubImage: saved.useGithubImage !== false,
  };
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 設定は保存できなくても取り込み自体は続ける
  }
}

const settings = loadSettings();

const RELEASE_CACHE_MS = 10 * 60 * 1000;

const gh = {
  repos: [],
  releases: new Map(), // full_name → { downloads, at }。API の回数を節約するため少しの間だけ覚えておく
  releaseQueue: Promise.resolve(), // リリースの確認が重ならないよう順番に行う
  selected: new Set(), // full_name
  showForks: false,
  request: 0,
};

// https://github.com/Owner/Repo(.git) → "owner/repo"
function repoKey(url) {
  const match = String(url ?? '').match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

// homepage が設定されていればそれ、なければ GitHub Pages の URL
function launchFromRepo(repo) {
  const homepage = safeUrl(completeUrl(repo.homepage ?? ''));
  if (homepage) return homepage;
  if (!repo.has_pages) return '';
  const owner = repo.owner.login.toLowerCase();
  return repo.name.toLowerCase() === `${owner}.github.io` ? `https://${owner}.github.io/` : `https://${owner}.github.io/${repo.name}/`;
}

function appFromRepo(repo) {
  return normalizeApp({
    name: repo.name,
    description: repo.description ?? '',
    status: repo.archived ? 'paused' : 'developing',
    tags: [repo.language, ...(repo.topics ?? [])].filter(Boolean),
    launch: launchFromRepo(repo),
    downloads: releaseDownloads(repo),
    repoUrl: repo.html_url,
    image: settings.useGithubImage ? `https://opengraph.githubassets.com/1/${repo.full_name}` : '',
    createdAt: repo.created_at,
    updatedAt: repo.pushed_at,
  });
}

// リポジトリURLで照合し、なければリポジトリURL未設定のアプリを名前で照合する
function findLinkedApp(repo, apps) {
  const key = repo.full_name.toLowerCase();
  return (
    apps.find((app) => repoKey(app.repoUrl) === key) ??
    apps.find((app) => !app.repoUrl && app.name.toLowerCase() === repo.name.toLowerCase())
  );
}

// 新しいリリースが出たら差し替える。手で書いた別の場所の URL があるときや、リリースが取れなかったときは変えない
function latestDownloads(app, repo) {
  const fresh = releaseDownloads(repo);
  const prefix = `https://github.com/${repo.full_name}/releases/download/`.toLowerCase();
  const fromRelease = app.downloads.every((url) => url.toLowerCase().startsWith(prefix));
  return fresh.length > 0 && fromRelease ? fresh : app.downloads;
}

// 手で編集した内容を消さないよう、空欄の項目だけを GitHub の情報で埋める（ダウンロードだけは最新のリリースに追従する）
function fillFromRepo(app, repo) {
  const fresh = appFromRepo(repo);
  return {
    ...app,
    description: app.description || fresh.description,
    tags: app.tags.length > 0 ? app.tags : fresh.tags,
    launch: app.launch || fresh.launch,
    downloads: latestDownloads(app, repo),
    repoUrl: app.repoUrl || fresh.repoUrl,
    image: app.image || fresh.image,
    updatedAt: fresh.updatedAt > app.updatedAt ? fresh.updatedAt : app.updatedAt,
  };
}

async function githubFetch(url) {
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('GitHub に接続できませんでした。ネットワークを確認してください');
  }
  if (res.status === 403 || res.status === 429) {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const at = reset ? new Date(reset * 1000).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '';
    throw new Error(`GitHub API の利用回数の上限（1時間に60回）に達しました。${at ? `${at} 以降に` : 'しばらくしてから'}もう一度お試しください`);
  }
  return res;
}

async function fetchRepos(user) {
  const repos = [];
  let url = `https://api.github.com/users/${encodeURIComponent(user)}/repos?per_page=100&sort=pushed&type=owner`;
  while (url) {
    const res = await githubFetch(url);
    if (res.status === 404) throw new Error(`ユーザー「${user}」が見つかりません`);
    if (!res.ok) throw new Error(`取得に失敗しました（HTTP ${res.status}）`);
    repos.push(...(await res.json()));
    url = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
  }
  return repos;
}

// Windows / Linux 用のファイルが付いた最新のリリースを使う。正式版がなければ Pre-release を使う
async function fetchDownloads(repo) {
  const res = await githubFetch(`https://api.github.com/repos/${repo.full_name}/releases?per_page=20`);
  if (!res.ok) throw new Error(`リリースの取得に失敗しました（HTTP ${res.status}）`);
  const releases = (await res.json())
    .filter((release) => !release.draft)
    .map((release) => ({
      prerelease: release.prerelease,
      downloads: parseDownloads(release.assets.map((asset) => asset.browser_download_url)),
    }))
    .filter((release) => release.downloads.length > 0);
  return (releases.find((release) => !release.prerelease) ?? releases[0])?.downloads ?? [];
}

const releaseDownloads = (repo) => gh.releases.get(repo.full_name)?.downloads ?? [];

// まだ確認していないリポジトリのリリースを調べる。1件でも失敗したら残りはやめて、そのエラーを返す
function loadReleases(repos) {
  const run = async () => {
    const queue = repos.filter((repo) => !(Date.now() - gh.releases.get(repo.full_name)?.at < RELEASE_CACHE_MS));
    let failure = null;
    const worker = async () => {
      while (queue.length > 0 && !failure) {
        const repo = queue.shift();
        try {
          gh.releases.set(repo.full_name, { downloads: await fetchDownloads(repo), at: Date.now() });
        } catch (error) {
          failure = error;
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    return failure;
  };
  gh.releaseQueue = gh.releaseQueue.then(run);
  return gh.releaseQueue;
}

function visibleRepos() {
  return gh.repos.filter((repo) => gh.showForks || !repo.fork);
}

function selectedRepos() {
  return visibleRepos().filter((repo) => gh.selected.has(repo.full_name));
}

function showGhError(message) {
  els.ghError.textContent = message;
  els.ghError.hidden = false;
}

function updateImportButton() {
  const count = selectedRepos().length;
  els.ghImportBtn.disabled = count === 0;
  els.ghImportBtn.textContent = count > 0 ? `${count} 件を取り込む` : '取り込む';
}

function osBadges(repo) {
  const systems = new Set(releaseDownloads(repo).map((url) => describeDownload(url).os));
  return [...systems].map((os) => h('span', { className: 'badge badge--launch' }, OS_LABELS[os]));
}

// 選択中のチェックやスクロール位置を動かさないよう、バッジだけを差し替える
function refreshOsBadges() {
  for (const repo of visibleRepos()) {
    els.ghList.querySelector(`[data-repo="${repo.full_name}"]`)?.replaceChildren(...osBadges(repo));
  }
}

function renderRepo(repo, ignored) {
  const linked = findLinkedApp(repo, state.apps);
  const launch = launchFromRepo(repo);
  const badge = (text, modifier = '') => h('span', { className: `badge ${modifier}` }, text);
  return h(
    'li',
    {},
    h(
      'label',
      { className: 'gh-repo' },
      h('input', {
        type: 'checkbox',
        checked: gh.selected.has(repo.full_name),
        onchange: (event) => {
          if (event.currentTarget.checked) gh.selected.add(repo.full_name);
          else gh.selected.delete(repo.full_name);
          updateImportButton();
        },
      }),
      h(
        'span',
        { className: 'gh-repo__main' },
        h(
          'span',
          { className: 'gh-repo__head' },
          h('span', { className: 'gh-repo__name' }, repo.name),
          launch && badge(repo.has_pages && !repo.homepage ? 'Pages' : 'Web', 'badge--launch'),
          h('span', { className: 'gh-repo__os', 'data-repo': repo.full_name }, osBadges(repo)),
          linked && badge('登録済み', 'badge--linked'),
          !linked && ignored.has(repo.full_name.toLowerCase()) && badge('前回除外'),
          repo.fork && badge('フォーク'),
          repo.archived && badge('アーカイブ'),
          repo.language && h('span', { className: 'gh-repo__lang' }, repo.language),
        ),
        repo.description && h('span', { className: 'gh-repo__desc' }, repo.description),
      ),
    ),
  );
}

function renderRepoList() {
  const ignored = new Set(settings.ignoredRepos);
  els.ghResult.hidden = gh.repos.length === 0;
  els.ghForksLabel.hidden = !gh.repos.some((repo) => repo.fork);
  els.ghList.replaceChildren(...visibleRepos().map((repo) => renderRepo(repo, ignored)));
  updateImportButton();
}

async function loadRepos() {
  // 「@name」や「https://github.com/name」と入力されても受け付ける
  const user = els.ghUser.value.trim().replace(/^https?:\/\/(?:www\.)?github\.com\//i, '').replace(/^@/, '').split('/')[0];
  els.ghError.hidden = true;
  if (!/^[a-z\d-]{1,39}$/i.test(user)) {
    showGhError('GitHub のユーザー名を入力してください');
    els.ghUser.focus();
    return;
  }

  const request = ++gh.request;
  gh.repos = [];
  renderRepoList();
  els.ghFetchBtn.disabled = true;
  els.ghStatus.textContent = `${user} のリポジトリを取得中…`;
  try {
    const repos = (await fetchRepos(user)).filter((repo) => !isSelfRepoName(repo.name));
    if (request !== gh.request) return;
    settings.githubUser = user;
    saveSettings();
    const ignored = new Set(settings.ignoredRepos);
    gh.repos = repos;
    gh.selected = new Set(repos.filter((repo) => !repo.fork && !ignored.has(repo.full_name.toLowerCase())).map((repo) => repo.full_name));
    const summary = repos.length > 0 ? `${repos.length} 件の public リポジトリ` : 'public リポジトリがありません';
    els.ghStatus.textContent = summary;
    renderRepoList();
    els.ghFetchBtn.disabled = false;

    const targets = selectedRepos();
    if (targets.length === 0) return;
    els.ghStatus.textContent = `${summary}（Windows / Linux アプリのリリースを確認中…）`;
    const failure = await loadReleases(targets);
    if (request !== gh.request) return;
    refreshOsBadges();
    els.ghStatus.textContent = failure ? `${summary}（リリースを確認できませんでした: ${failure.message}）` : summary;
  } catch (error) {
    if (request !== gh.request) return;
    els.ghStatus.textContent = '';
    showGhError(error.message);
  } finally {
    if (request === gh.request) els.ghFetchBtn.disabled = false;
  }
}

function openGithubDialog() {
  els.ghUser.value = settings.githubUser;
  els.ghUseImage.checked = settings.useGithubImage;
  els.ghShowForks.checked = gh.showForks;
  els.ghError.hidden = true;
  els.ghStatus.textContent = '';
  gh.repos = [];
  renderRepoList();
  els.ghDialog.showModal();
  // 前回のユーザー名を覚えていれば、開いたらすぐ取得する
  if (settings.githubUser) loadRepos();
  else els.ghUser.focus();
}

async function importRepos() {
  const repos = selectedRepos();
  const request = gh.request;
  // 一覧を出したあとにチェックを付けたリポジトリは、ここでリリースを確認する
  els.ghImportBtn.disabled = true;
  els.ghImportBtn.textContent = 'リリースを確認中…';
  const failure = await loadReleases(repos);
  if (request !== gh.request || !els.ghDialog.open) return;
  updateImportButton();

  settings.useGithubImage = els.ghUseImage.checked;
  let apps = [...state.apps];
  let added = 0;
  let updated = 0;
  for (const repo of repos) {
    const linked = findLinkedApp(repo, apps);
    if (!linked) {
      apps.push(appFromRepo(repo));
      added++;
      continue;
    }
    const filled = fillFromRepo(linked, repo);
    if (JSON.stringify(filled) !== JSON.stringify(linked)) {
      apps = apps.map((app) => (app.id === linked.id ? filled : app));
      updated++;
    }
  }
  if (!commit(apps)) {
    showGhError(SAVE_FAILED);
    return;
  }

  // チェックを外したリポジトリは、次回もチェックを外した状態で表示する
  const ignored = new Set(settings.ignoredRepos);
  for (const repo of visibleRepos()) {
    const key = repo.full_name.toLowerCase();
    if (gh.selected.has(repo.full_name)) ignored.delete(key);
    else ignored.add(key);
  }
  settings.ignoredRepos = [...ignored];
  saveSettings();

  els.ghDialog.close();
  const note = failure ? '。一部のリリースは確認できなかったため、ダウンロードは次回の取り込みで入ります' : '';
  showToast(`GitHub から取り込みました（追加 ${added} 件・更新 ${updated} 件）${note}`);
}

// ---------- イベント ----------

els.search.addEventListener('input', () => {
  state.query = els.search.value;
  render();
});
els.statusFilter.addEventListener('change', () => {
  state.status = els.statusFilter.value;
  render();
});
els.sort.addEventListener('change', () => {
  state.sort = els.sort.value;
  render();
});

els.addBtn.addEventListener('click', () => openDialog());
els.emptyAddBtn.addEventListener('click', () => openDialog());
els.emptyClearBtn.addEventListener('click', () => {
  state.query = els.search.value = '';
  state.status = els.statusFilter.value = '';
  state.tag = '';
  render();
});

els.form.addEventListener('submit', submitForm);
field('launch').addEventListener('input', updateLaunchHint);
els.deleteBtn.addEventListener('click', deleteEditingApp);
els.cancelBtn.addEventListener('click', () => els.dialog.close());

els.imageZone.addEventListener('click', () => els.imageInput.click());
els.imagePickBtn.addEventListener('click', () => els.imageInput.click());
els.imageRemoveBtn.addEventListener('click', () => setDraftImage(''));
els.imageInput.addEventListener('change', async () => {
  const [file] = els.imageInput.files;
  if (file) await useImageFile(file);
  els.imageInput.value = '';
});
els.imageZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  els.imageZone.classList.add('is-dragover');
});
els.imageZone.addEventListener('dragleave', () => els.imageZone.classList.remove('is-dragover'));
els.imageZone.addEventListener('drop', (event) => {
  event.preventDefault();
  els.imageZone.classList.remove('is-dragover');
  useImageFile(event.dataTransfer?.files[0]);
});
// ダイアログを開いている間に貼り付けた画像をプレビューにする（文字の貼り付けは邪魔しない）
els.dialog.addEventListener('paste', (event) => {
  const file = [...(event.clipboardData?.files ?? [])].find((item) => item.type.startsWith('image/'));
  const intoText = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
  if (!file || (intoText && event.clipboardData.getData('text/plain'))) return;
  event.preventDefault();
  useImageFile(file);
});

els.githubBtn.addEventListener('click', openGithubDialog);
els.emptyGithubBtn.addEventListener('click', openGithubDialog);
els.ghForm.addEventListener('submit', (event) => {
  event.preventDefault();
  gh.releases.clear(); // 「取得」を押したときは最新のリリースを見に行く
  loadRepos();
});
els.ghShowForks.addEventListener('change', () => {
  gh.showForks = els.ghShowForks.checked;
  renderRepoList();
});
els.ghSelectAll.addEventListener('click', () => {
  for (const repo of visibleRepos()) gh.selected.add(repo.full_name);
  renderRepoList();
});
els.ghSelectNone.addEventListener('click', () => {
  for (const repo of visibleRepos()) gh.selected.delete(repo.full_name);
  renderRepoList();
});
els.ghImportBtn.addEventListener('click', importRepos);
els.ghCancelBtn.addEventListener('click', () => els.ghDialog.close());

els.exportBtn.addEventListener('click', exportApps);
els.importBtn.addEventListener('click', () => els.importFile.click());
els.importFile.addEventListener('change', async () => {
  const [file] = els.importFile.files;
  if (file) await importApps(file);
  els.importFile.value = '';
});

// 「/」で検索欄へ
document.addEventListener('keydown', (event) => {
  const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
  if (event.key === '/' && !typing && !els.dialog.open && !els.ghDialog.open) {
    event.preventDefault();
    els.search.focus();
  }
});

// 別タブで編集されたら反映する
window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY) {
    state.apps = loadApps();
    render();
  }
});

state.apps = loadApps();
render();
if (state.apps.length > 0) requestPersistentStorage();
