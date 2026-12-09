// Interface text in Chinese and English.

const STRINGS = {
  zh: {
    open: '打开',
    openFile: '打开文件…',
    export: '导出',
    theme: '切换明暗主题',
    shortcuts: '快捷键',
    zoomOut: '缩小（Ctrl −）',
    zoomIn: '放大（Ctrl +）',
    zoomFit: '全曲',
    zoomLoop: '循环段',
    emptyTitle: '把音频或视频文件拖到这里',
    emptyBody:
      '能打开 MP3、FLAC、WAV、M4A、OGG、WMA、APE 等几乎所有音频格式，也能读取 MP4、MKV 等视频里的音轨。',
    recent: '最近打开',
    playPause: '播放 / 暂停（空格）',
    replay: '回到起点重播（Enter）',
    addMarker: '加标记',
    addMarkerTip: '在当前位置加标记（M）',
    speed: '速度',
    slower: '慢 5%（↓）',
    faster: '快 5%（↑）',
    dblReset: '双击复位',
    pitch: '音高',
    pitchDown: '降半音（−）',
    pitchUp: '升半音（=）',
    semitones: '半音',
    fineTune: '微调',
    formant: '保持人声音色',
    formantTip: '变调时保持共振峰，人声不会变尖或变闷。纯乐器一般不需要。',
    loop: '循环',
    saveLoop: '保存',
    saveLoopTip: '保存这段循环，之后按数字键 1–9 调出（S）',
    clear: '清除',
    loopOn: '循环播放',
    loopTip: '开关循环（L）',
    setA: '把起点 A 设在当前位置（A）',
    setB: '把终点 B 设在当前位置（B）',
    rampA: '每遍加快',
    rampB: '% 至',
    volume: '音量',
    channels: '声道',
    chStereo: '立体声',
    chLeft: '仅左声道',
    chRight: '仅右声道',
    chMono: '单声道',
    chKaraoke: '消除中置人声',
    cancel: '取消',
    ok: '确定',
    close: '关闭',
    exportTitle: '导出音频',
    exportSummary: '按当前设置导出：速度 {speed}%，音高 {pitch}。',
    exportAll: '整首',
    exportLoop: '仅循环段（{a} – {b}）',
    exportNoLoop: '仅循环段（还没有设置循环）',
    exportChoose: '选择保存位置…',
    exporting: '正在导出… {pct}%',
    exported: '已导出：{name}',
    reveal: '在文件夹中显示',
    exportTooLong: '这段音频太长，无法一次导出。请先圈出较短的一段循环，再导出循环段。',
    exportFailed: '导出失败：{msg}',
    decoding: '正在解码',
    errOpen: '无法打开“{name}”：{msg}',
    errNoAudio: '“{name}”里没有音轨。',
    errMissing: '找不到“{name}”，它可能已被移动或删除。',
    errNotMedia: '“{name}”不是能识别的音频或视频文件。',
    errDenied: '没有读取“{name}”的权限。',
    errTooLong: '“{name}”太长，内存里放不下。请先截取出要练习的那一段再打开。',
    warnPartial: '文件可能已损坏，只解码出了前 {t}。',
    needLoop: '先在波形上拖出一段，或按 A、B 设置起点和终点。',
    loopSaved: '已保存为循环 {n}，按数字键 {n} 调出。',
    addMarkerHere: '在这里加标记',
    setAHere: '设为循环起点 A',
    setBHere: '设为循环终点 B',
    rename: '重命名',
    delete: '删除',
    markerName: '标记名称',
    semitoneUnit: '半音',
    langButton: 'EN',
    keys: [
      ['空格', '播放 / 暂停'],
      ['Enter', '回到起点（循环开启时为 A 点）重新播放'],
      ['← →', '后退 / 前进 2 秒，按住 Shift 为 10 秒'],
      ['Ctrl ← →', '跳到上一个 / 下一个标记'],
      ['Home', '回到开头'],
      ['↑ ↓', '速度 ±5%，按住 Shift 为 ±1%'],
      ['= −', '升 / 降半音'],
      ['A  B', '把循环起点 / 终点设在当前位置'],
      ['L', '开关循环'],
      ['C', '清除循环'],
      ['S', '保存当前循环'],
      ['1 – 9', '调出保存的循环'],
      ['M', '在当前位置加标记'],
      ['Z', '缩放到循环段'],
      ['Ctrl + − 0', '放大 / 缩小 / 显示全曲'],
      ['滚轮', '缩放波形；Shift + 滚轮左右滚动'],
      ['Ctrl O / E', '打开文件 / 导出音频'],
    ],
  },
  en: {
    open: 'Open',
    openFile: 'Open a file…',
    export: 'Export',
    theme: 'Switch light or dark',
    shortcuts: 'Keyboard shortcuts',
    zoomOut: 'Zoom out (Ctrl −)',
    zoomIn: 'Zoom in (Ctrl +)',
    zoomFit: 'Whole track',
    zoomLoop: 'Loop',
    emptyTitle: 'Drop an audio or video file here',
    emptyBody:
      'Opens nearly any audio format (MP3, FLAC, WAV, M4A, OGG, WMA, APE and more) and the soundtrack of videos such as MP4 or MKV.',
    recent: 'Recent',
    playPause: 'Play / pause (Space)',
    replay: 'Play again from the start point (Enter)',
    addMarker: 'Add marker',
    addMarkerTip: 'Add a marker at the playhead (M)',
    speed: 'Speed',
    slower: '5% slower (↓)',
    faster: '5% faster (↑)',
    dblReset: 'Double-click to reset',
    pitch: 'Pitch',
    pitchDown: 'Down a semitone (−)',
    pitchUp: 'Up a semitone (=)',
    semitones: 'semitones',
    fineTune: 'Fine',
    formant: 'Keep voices natural',
    formantTip: 'Holds formants in place while shifting pitch, so voices do not turn thin or boomy. Rarely needed for instruments.',
    loop: 'Loop',
    saveLoop: 'Save',
    saveLoopTip: 'Save this loop; recall it later with keys 1–9 (S)',
    clear: 'Clear',
    loopOn: 'Repeat',
    loopTip: 'Turn the loop on or off (L)',
    setA: 'Set loop start A at the playhead (A)',
    setB: 'Set loop end B at the playhead (B)',
    rampA: 'Each pass +',
    rampB: '% up to',
    volume: 'Volume',
    channels: 'Channels',
    chStereo: 'Stereo',
    chLeft: 'Left only',
    chRight: 'Right only',
    chMono: 'Mono',
    chKaraoke: 'Remove centre vocals',
    cancel: 'Cancel',
    ok: 'OK',
    close: 'Close',
    exportTitle: 'Export audio',
    exportSummary: 'Exports with the current settings: speed {speed}%, pitch {pitch}.',
    exportAll: 'Whole track',
    exportLoop: 'Loop only ({a} – {b})',
    exportNoLoop: 'Loop only (no loop set yet)',
    exportChoose: 'Choose where to save…',
    exporting: 'Exporting… {pct}%',
    exported: 'Exported: {name}',
    reveal: 'Show in folder',
    exportTooLong: 'This is too long to export in one go. Mark a shorter loop, then export the loop.',
    exportFailed: 'Export failed: {msg}',
    decoding: 'Decoding',
    errOpen: 'Cannot open “{name}”: {msg}',
    errNoAudio: '“{name}” has no audio track.',
    errMissing: '“{name}” cannot be found. It may have been moved or deleted.',
    errNotMedia: '“{name}” is not an audio or video file MusicTrainer can read.',
    errDenied: 'You do not have permission to read “{name}”.',
    errTooLong: '“{name}” is too long to fit in memory. Cut out the part you want to practise and open that.',
    warnPartial: 'The file may be damaged; only the first {t} could be decoded.',
    needLoop: 'Drag across the waveform, or press A and B, to mark a start and end first.',
    loopSaved: 'Saved as loop {n}. Press {n} to recall it.',
    addMarkerHere: 'Add a marker here',
    setAHere: 'Set loop start A',
    setBHere: 'Set loop end B',
    rename: 'Rename',
    delete: 'Delete',
    markerName: 'Marker name',
    semitoneUnit: 'st',
    langButton: '中文',
    keys: [
      ['Space', 'Play / pause'],
      ['Enter', 'Play again from the start point (A when the loop is on)'],
      ['← →', 'Back / forward 2 s; hold Shift for 10 s'],
      ['Ctrl ← →', 'Previous / next marker'],
      ['Home', 'Go to the beginning'],
      ['↑ ↓', 'Speed ±5%; hold Shift for ±1%'],
      ['= −', 'Pitch up / down a semitone'],
      ['A  B', 'Set loop start / end at the playhead'],
      ['L', 'Turn the loop on or off'],
      ['C', 'Clear the loop'],
      ['S', 'Save the current loop'],
      ['1 – 9', 'Recall a saved loop'],
      ['M', 'Add a marker at the playhead'],
      ['Z', 'Zoom to the loop'],
      ['Ctrl + − 0', 'Zoom in / out / whole track'],
      ['Wheel', 'Zoom the waveform; Shift + wheel scrolls'],
      ['Ctrl O / E', 'Open a file / export audio'],
    ],
  },
};

let lang = 'zh';

export function getLang() {
  return lang;
}

export function t(key, vars) {
  let s = STRINGS[lang][key] ?? STRINGS.en[key] ?? key;
  if (vars && typeof s === 'string') s = s.replace(/\{(\w+)\}/g, (_m, k) => (k in vars ? String(vars[k]) : ''));
  return s;
}

/** Switch language and refresh every element tagged with data-i18n*. */
export function setLang(next) {
  lang = next === 'zh' ? 'zh' : 'en';
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
}

/** 83.456 -> "1:23.46"; `decimals` 0..3. */
export function formatTime(seconds, decimals = 2) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const scale = 10 ** decimals;
  const total = Math.round(seconds * scale);
  const whole = Math.floor(total / scale);
  const m = Math.floor(whole / 60);
  const s = String(whole % 60).padStart(2, '0');
  const frac = decimals ? '.' + String(total % scale).padStart(decimals, '0') : '';
  return `${m}:${s}${frac}`;
}

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

/** MIDI 69 -> "A4" */
export function noteName(midi) {
  return NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}
