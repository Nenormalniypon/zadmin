'use strict';

const { Tray, nativeImage, screen, clipboard } = require('electron');
const { notify } = require('./startMenu');

/**
 * Tray icon: left click opens the window, right click shows a small menu.
 * The icon is replaced with the themed logo as soon as the window renders it.
 */
function createTray({ iconPath, showWindow, isHostBusy, endHostSession, quit, popups, getId, version }) {
  const tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 32, height: 32, quality: 'best' }));
  tray.setToolTip('Z Admin');
  let status = '';

  // right click: a small M3 window next to the tray icon instead of the grey Windows menu
  function openMenu() {
    if (popups.isOpen('tray')) { popups.close('tray'); return; }
    const W = 300, H = isHostBusy() ? 286 : 240;
    const b = tray.getBounds();
    const d = screen.getDisplayNearestPoint({ x: b.x, y: b.y });
    const wa = d.workArea;
    let x = Math.round(b.x + b.width / 2 - W / 2);
    x = Math.max(wa.x + 8, Math.min(wa.x + wa.width - W - 8, x));
    const y = b.y >= wa.y + wa.height / 2 ? wa.y + wa.height - H - 8 : wa.y + 8; // taskbar at the bottom or the top
    popups.open('tray', {
      width: W, height: H, at: { x, y }, closeOnBlur: true,
      payload: { id: getId(), status, busy: isHostBusy(), version },
      onMessage: (type) => {
        if (type === 'open') { popups.close('tray'); showWindow(); }
        else if (type === 'copy') { clipboard.writeText(String(getId()).replace(/\s/g, '')); return true; }
        else if (type === 'end') { popups.close('tray'); endHostSession(); }
        else if (type === 'quit') { popups.close('tray'); quit(); }
        return true;
      },
    });
  }

  tray.on('click', showWindow);
  tray.on('right-click', openMenu);

  let hintShown = false;
  return {
    setImage(img) {
      if (!tray.isDestroyed()) tray.setImage(img.resize({ width: 32, height: 32, quality: 'best' }));
    },
    setStatus(text) {
      status = text || '';
      if (!tray.isDestroyed()) tray.setToolTip(text ? `Z Admin: ${text}` : 'Z Admin');
    },
    /** One-time hint the first time the window goes to the tray. */
    hintOnce() {
      if (hintShown) return;
      hintShown = true;
      notify({ title: 'Z Admin свёрнут в трей', body: 'Программа продолжает работать. Открыть её можно значком в трее.' });
    },
    destroy() { if (!tray.isDestroyed()) tray.destroy(); },
  };
}

module.exports = { createTray };
