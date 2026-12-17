// Download links from the latest release, a copy button on code blocks, the theme switch and the docs menu.
(function () {
  var REPO = 'mahdikhashan/pi-ml-research'
  var pick = { mac: /\.dmg$/i, win: /\.exe$/i, linux: /\.AppImage$/i }
  fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
    .then(function (r) { return r.ok ? r.json() : Promise.reject() })
    .then(function (rel) {
      document.querySelectorAll('[data-dl]').forEach(function (a) {
        var asset = (rel.assets || []).filter(function (x) { return pick[a.dataset.dl].test(x.name) })[0]
        if (asset) a.href = asset.browser_download_url
        else if (a.dataset.dl !== 'mac') a.style.display = 'none'
      })
      var note = document.querySelector('[data-dl-note]')
      if (note && rel.tag_name) note.insertAdjacentHTML('afterbegin', rel.tag_name + ' · ')
    })
    .catch(function () { /* the links already point at the releases page */ })

  document.querySelectorAll('.doc pre').forEach(function (pre) {
    var b = document.createElement('button')
    b.type = 'button'; b.className = 'copy'; b.textContent = 'Copy'
    b.addEventListener('click', function () {
      navigator.clipboard.writeText(pre.innerText.replace(/\s*Copy$/, '')).then(function () {
        b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy' }, 1400)
      })
    })
    pre.appendChild(b)
  })

  var theme = document.querySelector('.theme')
  if (theme) theme.addEventListener('click', function () {
    var root = document.documentElement
    var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
    root.dataset.theme = dark ? 'light' : 'dark'
    try { localStorage.setItem('theme', root.dataset.theme) } catch (e) { /* private mode */ }
  })

  var toggle = document.querySelector('.side-toggle')
  if (toggle) toggle.addEventListener('click', function () {
    var open = toggle.parentElement.classList.toggle('open')
    toggle.setAttribute('aria-expanded', String(open))
  })
})()
