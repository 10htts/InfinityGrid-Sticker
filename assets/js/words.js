// ============================================
// SUGGESTED SEARCH WORDS
// ============================================
// A button that asks an AI for other words people might search for. It only asks
// when pressed, and nothing is added until a suggestion is tapped.

/** Fill `container` with the button, or with nothing when this site cannot suggest. */
function attachWordSuggestions(container, { getName, getGroup, getWords, addWord }) {
    if (!getCommunity()?.words) {
        container.innerHTML = '';
        return;
    }
    container.className = 'community-suggest stack-s';
    container.innerHTML = `<div class="row">
            <button type="button" class="btn btn-sm" data-suggest="ask">Suggest words</button>
            <span class="hint"></span>
        </div>
        <div class="community-suggested" hidden></div>
        <p class="meta" role="status"></p>`;
    const button = container.querySelector('button');
    const hint = container.querySelector('.hint');
    const chips = container.querySelector('.community-suggested');
    const status = container.querySelector('[role="status"]');
    let words = [];
    let busy = false;
    let request = null;

    const ready = () => {
        const name = getName().trim();
        if (request && (name !== request.name || getGroup() !== request.group)) {
            request = null;
            words = [];
            status.textContent = '';
            draw();
        }
        const named = Boolean(name);
        // A change event can fire between pressing and releasing this button.
        // Replacing its text during that click loses the click in WebKit.
        const label = busy ? 'Thinking…' : 'Suggest words';
        if (button.textContent !== label) button.textContent = label;
        button.disabled = busy || !named;
        const message = named ? 'The name and group are sent to an AI service.' : 'Give it a name first.';
        if (hint.textContent !== message) hint.textContent = message;
    };
    const draw = () => {
        const chip = (word, index) => `<button type="button" class="chip" data-suggest="${index}" aria-label="Add ${escapeHtml(word)}">${uiIcon('add')}${escapeHtml(word)}</button>`;
        chips.hidden = !words.length;
        chips.innerHTML = words.map(chip).join('')
            + (words.length > 1 ? '<button type="button" class="btn btn-sm btn-ghost" data-suggest="all">Add all</button>' : '');
    };
    const take = chosen => {
        for (const word of chosen) addWord(word);
        const have = new Set(getWords());
        words = words.filter(word => !have.has(word));
        status.textContent = chosen.some(word => !have.has(word)) ? `There is room for ${MAX_ICON_TAGS} words. Remove one first.` : '';
        draw();
    };
    const ask = async () => {
        if (busy) return;
        const name = getName().trim();
        if (!name) return;
        const group = getGroup();
        request = { name, group };
        busy = true;
        words = [];
        status.textContent = '';
        draw();
        ready();
        let data = null, problem = '';
        try {
            data = await _communityApi('/api/words', { method: 'POST', body: { name, ...(group && { group }), tags: getWords() } });
        } catch (error) {
            problem = _suggestionProblem(error);
        }
        busy = false;
        // The dialog was closed, or this answers a name that is no longer there.
        if (container.isConnected === false) return;
        ready();
        if (!request) return;
        const have = new Set(getWords());
        words = normalizeIconTags(Array.isArray(data?.words) ? data.words.slice(0, 12) : []).filter(word => !have.has(word));
        status.textContent = problem || (words.length ? '' : 'No new words this time.');
        draw();
    };

    container.addEventListener('click', event => {
        const chosen = event.target.closest?.('[data-suggest]')?.dataset.suggest;
        if (chosen === undefined) return;
        if (chosen === 'ask') return ask();
        ready();
        if (!words.length) return;
        take(chosen === 'all' ? words : [words[Number(chosen)]]);
    });
    // The name is typed elsewhere in the same dialog.
    const around = container.closest?.('dialog, form') || container;
    for (const type of ['input', 'change']) around.addEventListener(type, ready);
    ready();
}

/** One calm sentence about why there are no suggestions. */
function _suggestionProblem(error) {
    if (error.status === 429) return 'Too many requests right now. Try again later.';
    if (error.status === 503) {
        const sentence = error.data?.detail;
        return typeof sentence === 'string' ? cutText(sentence, 200) : 'Suggestions are not available right now.';
    }
    return error.message;
}
