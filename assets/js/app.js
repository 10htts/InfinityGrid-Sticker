// ============================================
// START
// ============================================
async function init() {
    loadSavedData();
    for (const start of [initMaker, initTray, initPrint, initIcons, initStudio, initCommunity, initSync]) {
        try { start(); } catch (error) { console.error('A part of the app failed to start:', error); }
    }
    window.addEventListener('hashchange', showCurrentView);
    showCurrentView();
    if (STORAGE_BLOCKED) showNotice('This browser does not let this site save anything. Download your labels before you close the page.', 'error');

    const result = await fetchIconsFromBackend();
    if (!result.success) {
        showNotice('The icons could not be loaded. Check the connection, then reload the page.', 'error');
        return;
    }
    forgetPreviews();
    emitStoreChange('icons');
}

document.addEventListener('DOMContentLoaded', init);
