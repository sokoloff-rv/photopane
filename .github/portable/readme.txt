PhotoPane — portable version for Windows
========================================

PhotoPane runs from this folder without installation, from a USB stick for example.
Start PhotoPane.exe.
Keep the folder where you can write to it: not in Program Files and not on read-only
media, or PhotoPane will not start.

- Keep the "PhotoPane Data" folder next to PhotoPane.exe. PhotoPane keeps its settings,
  downloaded local AI models and the window's size and place in it, not in your user
  profile. Your API keys for the cloud AI services are kept there too: mind that when
  you pass the folder on. Without the folder, PhotoPane works as an installed copy does
  and keeps its data in your user profile.
- PhotoPane needs the Microsoft Edge WebView2 Runtime. Windows 11 and an up-to-date
  Windows 10 have it; if PhotoPane does not start, install it from Microsoft:
  https://developer.microsoft.com/microsoft-edge/webview2/
- On the first start Windows SmartScreen may warn about an unknown publisher:
  click "More info", then "Run anyway".
- PSD files do not open in this copy by double click (it registers nothing in Windows):
  open them from PhotoPane or drag them onto its window.
- It does not update itself: when a new version is out, PhotoPane says so and offers to
  open its release page. Download the new zip there, close PhotoPane and replace
  PhotoPane.exe; your data stays.
- It does not run alongside an installed PhotoPane: started while that one is open,
  it only brings that window forward.

Releases: https://github.com/sokoloff-rv/photopane/releases


PhotoPane — портативная версия для Windows
==========================================

PhotoPane работает прямо из этой папки, без установки — например, с флешки.
Запустите PhotoPane.exe.
Держите папку там, где в неё можно записывать: не в Program Files и не на носителе
только для чтения, иначе PhotoPane не запустится.

- Держите папку «PhotoPane Data» рядом с PhotoPane.exe. В ней, а не в профиле
  пользователя, PhotoPane хранит настройки, скачанные локальные модели ИИ, размер
  и положение окна. Там же хранятся ваши API-ключи облачных ИИ-сервисов — помните
  об этом, если передаёте папку кому-то. Без этой папки PhotoPane работает как
  установленная программа и хранит данные в профиле пользователя.
- Для работы нужна среда Microsoft Edge WebView2. В Windows 11 и обновлённой Windows 10
  она уже есть; если PhotoPane не запускается, установите её с сайта Microsoft:
  https://developer.microsoft.com/microsoft-edge/webview2/
- При первом запуске Windows SmartScreen может предупредить о неизвестном издателе:
  нажмите «Подробнее», затем «Выполнить в любом случае».
- Файлы PSD не открываются в этой копии двойным щелчком (она ничего не регистрирует
  в Windows): открывайте их из PhotoPane или перетаскивайте в его окно.
- Сама она не обновляется: когда выйдет новая версия, PhotoPane сообщит об этом
  и предложит открыть страницу выпуска. Скачайте там новый архив, закройте PhotoPane
  и замените PhotoPane.exe — ваши данные останутся.
- Она не работает одновременно с установленным PhotoPane: если тот уже открыт,
  запуск просто выведет его окно на передний план.

Выпуски: https://github.com/sokoloff-rv/photopane/releases
