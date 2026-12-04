try {
  const raw = localStorage.getItem('parkpro.settings.v1')
  const settings = raw ? JSON.parse(raw) : {}
  const theme = settings.theme === 'system' || settings.theme === 'light' || settings.theme === 'dark'
    ? settings.theme
    : 'light'
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.style.colorScheme = dark ? 'dark' : 'light'
  if (settings.lang) root.lang = settings.lang === 'en' ? 'en' : settings.lang === 'hi' ? 'hi' : 'gu'
  if (settings.fontScale) root.style.setProperty('--font-scale', String(settings.fontScale))
} catch {}
