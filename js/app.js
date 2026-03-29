// ============================================================
//  听写小助手 - 主应用逻辑
//  数据通过 fetch 从 data/ 目录动态加载
// ============================================================

// ============================================================
//  全局状态
// ============================================================
let catalog = null;           // data/index.json 内容
let currentSubjectMeta = null; // 当前选中科目的元信息
let loadedData = {};          // 已加载的数据缓存 { "english/grade3-down.json": {...} }
let currentWords = [];
let currentUnitKey = '';
let currentUnitTitle = '';
let currentSubject = '';      // 'english' | 'chinese'
let dictationIndex = 0;
let isPaused = false;
let countdownTimer = null;
let countdownValue = 15;
let isPlaying = false;
let reviewResults = {};
let selectedEnVoice = null;
let selectedZhVoice = null;
let isRetryMode = false;
let retrySubject = '';
let COUNTDOWN_SECONDS = 15;

const STORAGE_KEY = 'dictation_mistakes';
const SETTINGS_KEY = 'dictation_settings';

// 防锁屏：用无声音频保持 iOS Safari 活跃
let wakeLockAudio = null;
let wakeLockEnabled = false;

function enableWakeLock() {
    if (wakeLockEnabled) return;
    try {
        // 方案1: Wake Lock API（Chrome/Edge支持）
        if ('wakeLock' in navigator) {
            navigator.wakeLock.request('screen').catch(() => {});
        }
        // 方案2: 无声音频循环（iOS Safari 核心方案）
        if (!wakeLockAudio) {
            // 创建一个极短的无声音频（使用 Web Audio API 生成）
            const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            const buffer = audioCtx.createBuffer(1, audioCtx.sampleRate * 0.5, audioCtx.sampleRate);
            // 静音内容（全是0）
            const channelData = buffer.getChannelData(0);
            for (let i = 0; i < channelData.length; i++) channelData[i] = 0;

            // 用 MediaElementSource 方案 — 创建 audio 元素
            const blob = generateSilentWav();
            wakeLockAudio = new Audio(URL.createObjectURL(blob));
            wakeLockAudio.loop = true;
            wakeLockAudio.volume = 0.01; // 极低音量
        }
        wakeLockAudio.play().catch(() => {});
        wakeLockEnabled = true;
    } catch (e) {
        console.log('防锁屏启动失败:', e);
    }
}

function disableWakeLock() {
    if (wakeLockAudio) {
        wakeLockAudio.pause();
    }
    wakeLockEnabled = false;
}

// 生成一个最小的静音 WAV 文件
function generateSilentWav() {
    const sampleRate = 8000;
    const duration = 1; // 1秒
    const numSamples = sampleRate * duration;
    const byteRate = sampleRate * 2;
    const blockAlign = 2;
    const dataSize = numSamples * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    // WAV header
    const writeStr = (offset, str) => { for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true); // 16-bit
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);
    // 静音数据（全0，已默认初始化）

    return new Blob([buffer], { type: 'audio/wav' });
}

// ============================================================
//  初始化
// ============================================================
window.addEventListener('DOMContentLoaded', async () => {
    // 检测 TTS 支持
    if (!('speechSynthesis' in window)) {
        document.getElementById('tts-warning').style.display = 'flex';
        return;
    }

    // 加载语音
    loadVoices();
    if (speechSynthesis.onvoiceschanged !== undefined) {
        speechSynthesis.onvoiceschanged = loadVoices;
    }

    // 加载设置
    loadSettings();
    updateMistakeBadge();

    // 加载数据目录
    try {
        const resp = await fetch('data/index.json');
        catalog = await resp.json();
        populateSubjects();
    } catch (e) {
        console.error('加载数据目录失败:', e);
    }
});

function loadVoices() {
    const voices = speechSynthesis.getVoices();
    selectedEnVoice = voices.find(v => v.lang === 'en-US' && v.name.toLowerCase().includes('female'))
        || voices.find(v => v.lang === 'en-US' && v.name.toLowerCase().includes('samantha'))
        || voices.find(v => v.lang === 'en-US')
        || voices.find(v => v.lang === 'en-GB')
        || voices.find(v => v.lang.startsWith('en'))
        || voices[0];
    selectedZhVoice = voices.find(v => v.lang === 'zh-CN' && v.name.toLowerCase().includes('female'))
        || voices.find(v => v.lang === 'zh-CN' && v.name.includes('Tingting'))
        || voices.find(v => v.lang === 'zh-CN')
        || voices.find(v => v.lang.startsWith('zh'))
        || voices[0];
}

function loadSettings() {
    try {
        const settings = JSON.parse(localStorage.getItem(SETTINGS_KEY));
        if (settings && settings.countdown) {
            COUNTDOWN_SECONDS = settings.countdown;
        }
    } catch {}
    document.getElementById('time-display').textContent = COUNTDOWN_SECONDS + '秒';
}

function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ countdown: COUNTDOWN_SECONDS }));
}

function adjustTime(delta) {
    COUNTDOWN_SECONDS = Math.max(5, Math.min(60, COUNTDOWN_SECONDS + delta));
    document.getElementById('time-display').textContent = COUNTDOWN_SECONDS + '秒';
    saveSettings();
}

// ============================================================
//  页面切换
// ============================================================
function showPage(pageId) {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.getElementById(pageId).classList.add('active');

    if (pageId === 'page-mistakes') renderMistakes();
    if (pageId === 'page-select') updateMistakeBadge();
}

// ============================================================
//  选择页逻辑 - 数据驱动
// ============================================================
function populateSubjects() {
    const sel = document.getElementById('sel-subject');
    sel.innerHTML = '<option value="">请选择科目</option>';
    catalog.subjects.forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.icon} ${s.name}`;
        sel.appendChild(opt);
    });
}

function onSubjectChange() {
    const subjectId = document.getElementById('sel-subject').value;
    currentSubject = subjectId;
    currentSubjectMeta = catalog?.subjects.find(s => s.id === subjectId) || null;

    const gradeSel = document.getElementById('sel-grade');
    const semesterSel = document.getElementById('sel-semester');
    const unitSel = document.getElementById('sel-unit');

    gradeSel.innerHTML = '<option value="">请选择年级</option>';
    semesterSel.innerHTML = '<option value="">请选择册别</option>';
    unitSel.innerHTML = '<option value="">请选择单元</option>';

    if (currentSubjectMeta) {
        gradeSel.disabled = false;
        currentSubjectMeta.grades.forEach(g => {
            const opt = document.createElement('option');
            opt.value = g.id;
            opt.textContent = g.name;
            gradeSel.appendChild(opt);
        });
    } else {
        gradeSel.disabled = true;
    }

    semesterSel.disabled = true;
    unitSel.disabled = true;
    document.getElementById('unit-info').style.display = 'none';
    document.getElementById('btn-start').disabled = true;
}

function onGradeChange() {
    const gradeId = document.getElementById('sel-grade').value;
    const semesterSel = document.getElementById('sel-semester');
    const unitSel = document.getElementById('sel-unit');

    semesterSel.innerHTML = '<option value="">请选择册别</option>';
    unitSel.innerHTML = '<option value="">请选择单元</option>';

    const gradeMeta = currentSubjectMeta?.grades.find(g => g.id === gradeId);
    if (gradeMeta) {
        semesterSel.disabled = false;
        gradeMeta.semesters.forEach(s => {
            const opt = document.createElement('option');
            opt.value = s.id;
            opt.textContent = s.name;
            opt.dataset.dataFile = s.dataFile;
            semesterSel.appendChild(opt);
        });
    } else {
        semesterSel.disabled = true;
    }

    unitSel.disabled = true;
    document.getElementById('unit-info').style.display = 'none';
    document.getElementById('btn-start').disabled = true;
}

async function onSemesterChange() {
    const semesterSel = document.getElementById('sel-semester');
    const unitSel = document.getElementById('sel-unit');
    const selectedOpt = semesterSel.selectedOptions[0];
    const dataFile = selectedOpt?.dataset?.dataFile;

    unitSel.innerHTML = '<option value="">请选择单元</option>';
    document.getElementById('unit-info').style.display = 'none';
    document.getElementById('btn-start').disabled = true;

    if (!dataFile) {
        unitSel.disabled = true;
        return;
    }

    // 加载数据文件（带缓存）
    try {
        if (!loadedData[dataFile]) {
            const resp = await fetch('data/' + dataFile);
            loadedData[dataFile] = await resp.json();
        }

        const data = loadedData[dataFile];
        unitSel.disabled = false;
        Object.keys(data.units).forEach(unitNum => {
            const opt = document.createElement('option');
            opt.value = unitNum;
            opt.textContent = data.units[unitNum].title;
            unitSel.appendChild(opt);
        });
    } catch (e) {
        console.error('加载数据文件失败:', e);
        unitSel.disabled = true;
    }
}

function onUnitChange() {
    const gradeId = document.getElementById('sel-grade').value;
    const semesterSel = document.getElementById('sel-semester');
    const unitNum = document.getElementById('sel-unit').value;
    const dataFile = semesterSel.selectedOptions[0]?.dataset?.dataFile;

    if (!unitNum || !dataFile || !loadedData[dataFile]) {
        document.getElementById('unit-info').style.display = 'none';
        document.getElementById('btn-start').disabled = true;
        return;
    }

    const data = loadedData[dataFile];
    const unitData = data.units[unitNum];
    const wordLabel = currentSubjectMeta?.wordLabel || '词';

    document.getElementById('unit-theme').textContent = unitData.title;
    document.getElementById('unit-count').textContent = unitData.words.length + ' 个' + wordLabel;

    const preview = document.getElementById('word-preview');
    preview.innerHTML = '';
    unitData.words.forEach(w => {
        const tag = document.createElement('span');
        tag.className = 'word-tag';
        tag.textContent = w.word;
        preview.appendChild(tag);
    });

    document.getElementById('unit-info').style.display = 'block';
    document.getElementById('btn-start').disabled = false;

    currentUnitKey = `${currentSubject}_${gradeId}_${semesterSel.value}_${unitNum}`;
    currentUnitTitle = unitData.title;
    currentWords = [...unitData.words];
}

// ============================================================
//  听写控制
// ============================================================
function startDictation() {
    if (currentWords.length === 0) return;

    // iOS SpeechSynthesis 解锁
    const unlock = new SpeechSynthesisUtterance('');
    unlock.volume = 0;
    speechSynthesis.speak(unlock);

    // 启用防锁屏
    enableWakeLock();

    dictationIndex = 0;
    isPaused = false;
    isPlaying = false;
    reviewResults = {};

    document.getElementById('dictation-unit-name').textContent = currentUnitTitle;
    updateDictationUI();
    showPage('page-dictation');

    setTimeout(() => playCurrentWord(), 800);
}

function updateDictationUI() {
    const total = currentWords.length;
    const current = dictationIndex + 1;
    document.getElementById('dictation-progress-text').textContent = `${current}/${total}`;
    const isCh = _isChinese();
    const label = isCh ? '个词语' : '个单词';
    document.getElementById('dictation-word-index').textContent = `第 ${current} ${label.substring(1)}`;
    document.getElementById('dictation-progress-bar').style.width = `${(current / total) * 100}%`;
}

function _isChinese() {
    if (isRetryMode) return retrySubject === 'chinese';
    return currentSubject === 'chinese';
}

function _getTtsConfig() {
    if (_isChinese()) {
        return { lang: 'zh-CN', rate: currentSubjectMeta?.ttsRate || 0.85, voice: selectedZhVoice };
    }
    return { lang: 'en-US', rate: currentSubjectMeta?.ttsRate || 0.75, voice: selectedEnVoice };
}

function playCurrentWord() {
    if (dictationIndex >= currentWords.length) {
        finishDictation();
        return;
    }

    isPlaying = true;
    updateDictationUI();
    setTimerLabel('正在播放...');
    document.getElementById('dictation-status').className = 'dictation-status playing';

    const word = currentWords[dictationIndex].word;

    speakWord(word, () => {
        if (isPaused) return;
        setTimeout(() => {
            if (isPaused) return;
            speakWord(word, () => {
                if (isPaused) return;
                isPlaying = false;
                startCountdown();
            });
        }, 2000);
    });
}

function speakWord(text, onEnd) {
    speechSynthesis.cancel();
    const cfg = _getTtsConfig();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = cfg.lang;
    utterance.rate = cfg.rate;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;
    if (cfg.voice) utterance.voice = cfg.voice;
    utterance.onend = () => { if (onEnd) onEnd(); };
    utterance.onerror = () => { if (onEnd) onEnd(); };
    speechSynthesis.speak(utterance);
}

function startCountdown() {
    countdownValue = COUNTDOWN_SECONDS;
    setTimerNumber(countdownValue);
    setTimerLabel('书写时间');
    document.getElementById('dictation-status').className = 'dictation-status waiting';
    updateTimerProgress(1);

    countdownTimer = setInterval(() => {
        if (isPaused) return;
        countdownValue--;
        setTimerNumber(countdownValue);
        updateTimerProgress(countdownValue / COUNTDOWN_SECONDS);

        const timerNum = document.getElementById('timer-number');
        if (countdownValue <= 5 && countdownValue > 0) {
            timerNum.style.color = '#FF6B6B';
            document.getElementById('timer-progress').style.stroke = '#FF6B6B';
        } else {
            timerNum.style.color = '';
            document.getElementById('timer-progress').style.stroke = '';
        }

        if (countdownValue <= 0) {
            clearInterval(countdownTimer);
            countdownTimer = null;
            timerNum.style.color = '';
            document.getElementById('timer-progress').style.stroke = '';
            dictationIndex++;
            playCurrentWord();
        }
    }, 1000);
}

function setTimerNumber(n) {
    document.getElementById('timer-number').textContent = n;
}

function setTimerLabel(text) {
    document.getElementById('timer-label').textContent = text;
}

function updateTimerProgress(fraction) {
    const circle = document.getElementById('timer-progress');
    const circumference = 2 * Math.PI * 90;
    circle.style.strokeDasharray = circumference;
    circle.style.strokeDashoffset = circumference * (1 - fraction);
}

function replayWord() {
    if (dictationIndex >= currentWords.length) return;
    speechSynthesis.cancel();
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    isPaused = false;
    updatePauseButton();
    playCurrentWord();
}

function togglePause() {
    isPaused = !isPaused;
    updatePauseButton();
    if (isPaused) {
        speechSynthesis.cancel();
        setTimerLabel('已暂停');
        document.getElementById('dictation-status').className = 'dictation-status paused';
    } else {
        if (countdownTimer) {
            setTimerLabel('书写时间');
            document.getElementById('dictation-status').className = 'dictation-status waiting';
        } else {
            playCurrentWord();
        }
    }
}

function updatePauseButton() {
    document.getElementById('icon-pause').style.display = isPaused ? 'none' : 'block';
    document.getElementById('icon-play').style.display = isPaused ? 'block' : 'none';
    document.getElementById('pause-text').textContent = isPaused ? '继续' : '暂停';
}

function skipWord() {
    speechSynthesis.cancel();
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    isPaused = false;
    updatePauseButton();
    dictationIndex++;
    playCurrentWord();
}

function confirmExit() {
    document.getElementById('modal-exit').style.display = 'flex';
    if (!isPaused) togglePause();
}

function closeModal() {
    document.getElementById('modal-exit').style.display = 'none';
    if (isPaused) togglePause();
}

function forceExit() {
    speechSynthesis.cancel();
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    isPaused = false;
    isPlaying = false;
    disableWakeLock();
    document.getElementById('modal-exit').style.display = 'none';
    showPage('page-select');
}

function finishDictation() {
    speechSynthesis.cancel();
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    isPlaying = false;
    disableWakeLock();
    renderReviewPage();
    showPage('page-review');
}

// 页面可见性：切回前台时尝试恢复
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && document.getElementById('page-dictation').classList.contains('active')) {
        // 从后台恢复时，重新激活音频防锁屏
        if (wakeLockEnabled && wakeLockAudio) {
            wakeLockAudio.play().catch(() => {});
        }
    }
});

// ============================================================
//  批改页逻辑
// ============================================================
function renderReviewPage() {
    const isCh = _isChinese();
    const wordLabel = isCh ? '个词语' : '个单词';

    document.getElementById('review-subtitle').textContent = `${currentUnitTitle} · 共${currentWords.length}${wordLabel}`;
    document.querySelector('.review-title').textContent = isRetryMode ? '重练完成！' : '听写完成！';

    reviewResults = {};
    const list = document.getElementById('review-list');
    list.innerHTML = '';

    currentWords.forEach((w, i) => {
        const item = document.createElement('div');
        item.className = 'review-item';
        item.id = `review-item-${i}`;
        item.innerHTML = `
            <div class="review-item-left">
                <span class="review-index">${i + 1}</span>
                <div class="review-word-info">
                    <span class="review-word">${w.word}</span>
                    <span class="review-meaning">${w.meaning}</span>
                </div>
            </div>
            <div class="review-item-right">
                <button class="mark-btn mark-correct" onclick="markWord(${i}, 'correct')" title="正确">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                </button>
                <button class="mark-btn mark-wrong" onclick="markWord(${i}, 'wrong')" title="错误">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
        `;
        list.appendChild(item);
    });

    const actionsEl = document.getElementById('review-actions');
    if (isRetryMode) {
        actionsEl.innerHTML = `
            <button class="btn-secondary" onclick="showPage('page-mistakes')"><span>📕 返回错题本</span></button>
            <button class="btn-primary" onclick="goHome()"><span>🏠 返回首页</span></button>
        `;
    } else {
        actionsEl.innerHTML = `
            <button class="btn-secondary" onclick="saveAndGoMistakes()"><span>📕 查看错题本</span></button>
            <button class="btn-primary" onclick="goHome()"><span>🔄 再来一次</span></button>
        `;
    }
    updateScoreDisplay();
}

function markWord(index, result) {
    reviewResults[index] = result;
    const item = document.getElementById(`review-item-${index}`);
    item.classList.remove('marked-correct', 'marked-wrong');
    item.classList.add(result === 'correct' ? 'marked-correct' : 'marked-wrong');
    if (!isRetryMode) saveMistakesFromReview();
    updateScoreDisplay();
}

function updateScoreDisplay() {
    let correct = 0, wrong = 0;
    Object.values(reviewResults).forEach(r => {
        if (r === 'correct') correct++;
        else if (r === 'wrong') wrong++;
    });
    document.getElementById('score-correct').textContent = correct;
    document.getElementById('score-wrong').textContent = wrong;
    const total = Object.keys(reviewResults).length;
    if (total > 0) {
        const rate = Math.round((correct / total) * 100);
        const rateEl = document.getElementById('score-rate');
        rateEl.textContent = rate + '%';
        rateEl.className = 'score-num ' + (rate >= 80 ? 'rate-high' : rate >= 60 ? 'rate-mid' : 'rate-low');
    } else {
        document.getElementById('score-rate').textContent = '-';
        document.getElementById('score-rate').className = 'score-num';
    }
}

// ============================================================
//  错题本逻辑
// ============================================================
function getMistakes() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; }
    catch { return {}; }
}

function saveMistakes(data) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    updateMistakeBadge();
}

function saveMistakesFromReview() {
    const mistakes = getMistakes();
    if (!mistakes[currentUnitKey]) {
        mistakes[currentUnitKey] = { title: currentUnitTitle, subject: currentSubject, words: [] };
    }

    const wrongWords = [];
    Object.entries(reviewResults).forEach(([idx, result]) => {
        if (result === 'wrong') {
            const w = currentWords[parseInt(idx)];
            wrongWords.push({ word: w.word, meaning: w.meaning, addedAt: new Date().toISOString(), reviewCount: 0 });
        }
    });

    const existingMap = {};
    (mistakes[currentUnitKey].words || []).forEach(w => { existingMap[w.word] = w; });

    const merged = wrongWords.map(w => {
        if (existingMap[w.word]) return { ...w, reviewCount: existingMap[w.word].reviewCount + 1 };
        return w;
    });

    mistakes[currentUnitKey].words = merged;
    if (merged.length === 0) delete mistakes[currentUnitKey];
    saveMistakes(mistakes);
}

function updateMistakeBadge() {
    const mistakes = getMistakes();
    let total = 0;
    Object.values(mistakes).forEach(unit => { total += (unit.words || []).length; });
    const badge = document.getElementById('mistake-badge');
    if (total > 0) {
        badge.style.display = 'flex';
        badge.textContent = total > 99 ? '99+' : total;
    } else {
        badge.style.display = 'none';
    }
}

function renderMistakes(filterUnit) {
    const mistakes = getMistakes();
    const tabs = document.getElementById('filter-tabs');
    const list = document.getElementById('mistakes-list');
    const emptyEl = document.getElementById('mistakes-empty');
    const retryBtn = document.getElementById('btn-retry');

    tabs.innerHTML = '';
    const allTab = document.createElement('button');
    allTab.className = 'filter-tab' + (!filterUnit ? ' active' : '');
    allTab.textContent = '全部';
    allTab.onclick = () => renderMistakes();
    tabs.appendChild(allTab);

    Object.keys(mistakes).forEach(key => {
        const tab = document.createElement('button');
        tab.className = 'filter-tab' + (filterUnit === key ? ' active' : '');
        const parts = key.split('_');
        const subj = parts[0] === 'chinese' ? '语' : '英';
        const unitNum = parts[3];
        tab.textContent = subj + unitNum;
        tab.onclick = () => renderMistakes(key);
        tabs.appendChild(tab);
    });

    let allWords = [];
    Object.entries(mistakes).forEach(([key, unit]) => {
        if (filterUnit && filterUnit !== key) return;
        (unit.words || []).forEach(w => {
            allWords.push({ ...w, unitKey: key, unitTitle: unit.title, subject: unit.subject || 'english' });
        });
    });

    if (allWords.length === 0) {
        emptyEl.style.display = 'flex';
        list.innerHTML = '';
        retryBtn.style.display = 'none';
        return;
    }

    emptyEl.style.display = 'none';
    retryBtn.style.display = 'flex';
    list.innerHTML = '';

    allWords.forEach((w, i) => {
        const card = document.createElement('div');
        card.className = 'mistake-card';
        card.id = `mistake-card-${i}`;
        const parts = w.unitKey.split('_');
        const subj = parts[0] === 'chinese' ? '语' : '英';
        const unitNum = parts[3];
        card.innerHTML = `
            <div class="mistake-card-left">
                <span class="mistake-unit-tag">${subj}${unitNum}</span>
                <div class="mistake-word-info">
                    <span class="mistake-word">${w.word}</span>
                    <span class="mistake-meaning">${w.meaning}</span>
                </div>
                ${w.reviewCount > 0 ? `<span class="mistake-count">练${w.reviewCount}次</span>` : ''}
            </div>
            <button class="btn-mastered" onclick="removeMistake('${w.unitKey}', '${w.word.replace(/'/g, "\\'")}', ${i})">
                已掌握 ✨
            </button>
        `;
        list.appendChild(card);
    });
}

function removeMistake(unitKey, word, cardIndex) {
    const card = document.getElementById(`mistake-card-${cardIndex}`);
    card.classList.add('removing');
    setTimeout(() => {
        const mistakes = getMistakes();
        if (mistakes[unitKey]) {
            mistakes[unitKey].words = mistakes[unitKey].words.filter(w => w.word !== word);
            if (mistakes[unitKey].words.length === 0) delete mistakes[unitKey];
        }
        saveMistakes(mistakes);
        renderMistakes();
    }, 300);
}

function clearAllMistakes() {
    const mistakes = getMistakes();
    const total = Object.values(mistakes).reduce((sum, u) => sum + (u.words || []).length, 0);
    if (total === 0) return;
    if (confirm('确定清空所有错题吗？此操作不可撤销。')) {
        saveMistakes({});
        renderMistakes();
    }
}

function retryMistakes() {
    const mistakes = getMistakes();
    let words = [];
    let detectedSubject = 'english';
    Object.entries(mistakes).forEach(([key, unit]) => {
        (unit.words || []).forEach(w => { words.push({ word: w.word, meaning: w.meaning }); });
        if (unit.subject === 'chinese') detectedSubject = 'chinese';
    });
    if (words.length === 0) return;

    currentWords = words;
    currentUnitKey = 'mistakes_retry';
    currentUnitTitle = '错题重练';
    isRetryMode = true;
    retrySubject = detectedSubject;
    dictationIndex = 0;
    isPaused = false;
    isPlaying = false;
    reviewResults = {};

    document.getElementById('dictation-unit-name').textContent = '📕 错题重练';
    updateDictationUI();
    showPage('page-dictation');

    enableWakeLock();

    const unlock = new SpeechSynthesisUtterance('');
    unlock.volume = 0;
    speechSynthesis.speak(unlock);
    setTimeout(() => playCurrentWord(), 800);
}

// ============================================================
//  导航辅助
// ============================================================
function saveAndGoMistakes() {
    saveMistakesFromReview();
    showPage('page-mistakes');
}

function goHome() {
    isRetryMode = false;
    retrySubject = '';
    showPage('page-select');
}
