/**
 * Help → Learn: concise, readable documentation for every part of PhotoPane (Russian and English).
 * Loaded lazily when the Learn window opens.
 */
export interface GuideItem {
  /** for the items that are opened from elsewhere (a tool's Show Help, ui/hiddentools.ts TOOL_GUIDE) */
  id?: string;
  /** title: Russian, English */
  t: [string, string];
  /** what it does and how to use it (paragraphs separated by \n\n) */
  d: [string, string];
  /** keys, shown as a badge */
  k?: string;
}
export interface GuideSection { id: string; t: [string, string]; intro?: [string, string]; items: GuideItem[] }

export const GUIDE: GuideSection[] = [
  {
    id: 'start', t: ['Начало работы', 'Getting started'],
    intro: [
      'Интерфейс PhotoPane устроен привычно: наверху находится главное меню, прямо под ним — параметры выбранного инструмента. Слева собраны сами инструменты, справа расположены панели «Навигатор», «История» и «Слои», а внизу идёт строка состояния с масштабом, размерами и цветовым профилем документа и короткими подсказками.',
      'PhotoPane uses a familiar layout: the menu bar sits at the top, with the active tool\'s options right below it. Tools are on the left, the Navigator, History, and Layers panels are on the right, and the status bar at the bottom shows the zoom level, document size, color profile, and quick tool tips.',
    ],
    items: [
      {
        t: ['Открыть и создать', 'Open and create'], k: 'Ctrl+O, Ctrl+N',
        d: [
          'Чтобы открыть изображение, выберите «Файл → Открыть», перетащите файлы на панель вкладок (пока ничего не открыто — в любое место окна) или вставьте картинку из буфера обмена сочетанием Ctrl+V. Файлы, которые вы недавно открывали или сохраняли, собраны в «Файл → Недавние файлы»; в браузере при повторном открытии может понадобиться снова разрешить доступ к файлу. Редактор поддерживает PNG, JPEG, WebP, GIF, BMP, AVIF и PSD со слоями, масками и редактируемым текстом.\n\nКоманда «Создать» открывает чистый документ с нужными размерами и фоном, а «Создать из буфера обмена» сразу делает новый документ из скопированного изображения. Если в буфере обмена есть изображение, набор «Буфер обмена» в окне нового документа подставляет его размер.\n\nОткрытые документы показываются вкладками. Их порядок легко поменять, перетащив вкладку вдоль панели, а «+» после них открывает новую вкладку с начальным экраном — документ, который вы затем откроете или создадите, появится на её месте.\n\nПравый клик по вкладке открывает её меню: «Закрыть», «Закрыть другие» и «Дублировать» — копия документа в соседней вкладке, без файла и с собственной историей. В программе для компьютера в этом меню есть ещё «Открыть в проводнике» (на Mac — «Показать в Finder», в Linux — «Показать в папке») и «Скопировать путь»: они работают для документа, который открыт из файла или сохранён в файл.',
          'Open images via File → Open, by dragging files onto the tab bar (or anywhere in the window when nothing is open yet), or by pasting from the clipboard with Ctrl+V. Files you opened or saved recently are listed in File → Open Recent; in a browser, you may be asked to allow access to a file again when you reopen it. PhotoPane supports PNG, JPEG, WebP, GIF, BMP, AVIF, and PSD files with layers, masks, and editable text.\n\nUse New to start with a blank canvas of your chosen size and background, or New from Clipboard to create a document from a copied image. When the clipboard holds an image, the Clipboard preset in the New Document window sets its size.\n\nOpen documents appear as tabs. Drag a tab along the bar to change their order, or click + after them to open a new tab with the start screen; the next document you open or create takes its place.\n\nRight-click a tab for its menu: Close, Close Others, and Duplicate, which opens a copy of the document in the next tab, with no file and a history of its own. In the desktop app the menu also has Show in Explorer (Reveal in Finder on a Mac, Show in Folder on Linux) and Copy Path, available for a document opened from a file or saved to one.',
        ],
      },
      {
        t: ['Сохранить и экспортировать', 'Save and export'], k: 'Ctrl+S, Ctrl+Shift+S',
        d: [
          '«Сохранить» перезаписывает файл в его исходном формате. Если работа ещё не закончена, лучше сохранить документ в PSD — в нём останутся все слои, маски, стили, редактируемый текст и направляющие.\n\nДокумент, который открыт из PSD или хотя бы раз сохранён в PSD, остаётся связан с этим файлом: «Сохранить» всегда записывает изменения в него, со слоями. «Сохранить как» в JPEG, PNG, WebP или PDF создаёт отдельный файл, а точка на вкладке остаётся, пока изменения не сохранены в PSD. Чтобы перейти на другой PSD, сохраните документ в PSD под новым именем.\n\nДанные съёмки (дата, камера, место) хранятся в JPEG и PSD. В PSD они записываются всегда. JPEG, сохранённый поверх своего файла, тоже их сохраняет, а в новый JPEG они попадают, если в окне сохранения или экспорта отметить «Сохранить метаданные».\n\nКоманда «Экспортировать как» сводит изображение в JPEG, PNG, WebP или PDF. В окне экспорта можно задать размер и качество и сразу увидеть итоговый вес файла; выбранное качество запоминается отдельно для каждого формата.',
          'Save writes changes back to the file in its current format. For work in progress, save as PSD to keep all your layers, masks, layer styles, editable text, and guides intact.\n\nA document opened from a PSD, or saved as one at least once, stays linked to that file: Save always writes your changes to it, layers included. Save As to JPEG, PNG, WebP, or PDF creates a separate file, and the dot on the tab stays until your changes are saved to the PSD. To switch to another PSD, save the document as PSD under a new name.\n\nShooting data (date, camera, location) is stored in JPEG and PSD files. A PSD always gets it. A JPEG saved over its own file keeps it too, and a new JPEG gets it when you tick Keep metadata in the save or export window.\n\nExport As flattens the image to JPEG, PNG, WebP, or PDF. You can adjust the dimensions and quality while seeing the resulting file size right away, and PhotoPane remembers your quality setting separately for each format.',
        ],
      },
      {
        t: ['Масштаб и перемещение', 'Zoom and navigation'], k: 'Ctrl+0, Ctrl+1, Space',
        d: [
          'Приближать и отдалять изображение под курсором удобнее всего колесом мыши с зажатым Ctrl или Alt (а если в настройках включить «Масштабирование колёсиком мыши» — и без клавиш). Для пошагового масштабирования есть Ctrl+= и Ctrl+−, Ctrl+0 вписывает документ целиком в окно, а Ctrl+1 показывает его в масштабе 100 %.\n\nЕсли зажать пробел, любой инструмент на время превратится в «Руку», чтобы свободно подвинуть холст. Ориентироваться на крупных снимках помогает и панель «Навигатор»: перетаскивайте в ней рамку видимой области или двигайте ползунок масштаба. Двойной клик по ползунку возвращает масштаб, с которым картинка открывается: большая вписывается в окно, небольшая показывается в масштабе 100 %.',
          'Zoom in and out around the cursor by holding Ctrl or Alt while scrolling the mouse wheel (or with no key at all if you turn on Zoom with scroll wheel in Settings). You can also step through zoom levels with Ctrl+= and Ctrl+−, fit the whole image on screen with Ctrl+0, or view it at 100% with Ctrl+1.\n\nHold Space to temporarily switch any tool to the Hand so you can pan around the canvas. On large images, you can also drag the visible frame or adjust the zoom slider in the Navigator panel. Double-click the slider to reset the zoom to the one an image opens with: a large image is fitted to the window, and a small one is shown at 100%.',
        ],
      },
      {
        t: ['История', 'History'], k: 'Ctrl+Z, Ctrl+Shift+Z',
        d: [
          'Каждое изменение записывается отдельным шагом в панели «История». Отменить действие можно нажатием Ctrl+Z, вернуть обратно — Ctrl+Shift+Z, а клик по любому шагу в списке сразу перенесёт документ в это состояние. Учтите, что если после отката внести новую правку, все последующие шаги из истории удалятся.\n\nИстория хранит до 100 последних шагов; это число можно изменить в настройках.',
          'Every edit is recorded as a step in the History panel. Press Ctrl+Z to undo, Ctrl+Shift+Z to redo, or click any step in the list to jump straight back to it. Keep in mind that making a new edit after stepping back discards all the later steps.\n\nHistory keeps up to 100 recent steps; you can change that number in Settings.',
        ],
      },
      {
        t: ['Сравнение (Просмотр → Дублировать и сравнить)', 'Compare (View → Duplicate and Compare)'],
        d: [
          'Делит рабочую область на две половины и открывает справа независимую копию документа со всей его историей. Так удобно откатить одну версию на несколько шагов назад или обработать её иначе и сравнить оба варианта рядом.\n\nМасштаб и положение холста синхронизируются между половинами. Даже если одну из копий увеличить в 2x или 4x, обе стороны будут показываться в одном видимом размере — точка в точку.',
          'Splits the workspace in two and opens an independent copy of your document on the right, complete with its own history. You can step one side back or try a different edit and compare both versions side by side.\n\nZoom and pan stay synced across both panes. Even if you upscale one side by 2x or 4x, PhotoPane matches their on-screen scale so you can compare them point for point.',
        ],
      },
      {
        t: ['Линейки, направляющие и привязка', 'Rulers, guides, and snapping'], k: 'Ctrl+R, Ctrl+;',
        d: [
          'Сочетание Ctrl+R включает линейки по краям холста; чтобы добавить направляющую, вытяните её мышкой с линейки или откройте «Просмотр → Создать направляющую», где можно задать тип, точный отступ и цвет. Действия с направляющими записываются в историю, так что их можно отменить по Ctrl+Z. Показать или скрыть направляющие можно клавишами Ctrl+;, а Ctrl+Shift+; включает привязку. Направляющие и их цвета сохраняются в PSD вместе с документом и открываются из PSD, сделанных в других программах.\n\nС привязкой всё, что вы перетаскиваете, само встаёт ровно: слой, несколько выбранных или связанных слоёв, выделенный фрагмент, контур выделения, рамка свободного трансформирования, а ещё выделение, фигура или текстовый блок, пока вы их рисуете. Края и середина прилипают к краям и середине холста и к направляющим, а к другим объектам на снимке — край к краю, середина к середине, по горизонтали и по вертикали сразу, а розовые линии показывают, с чем именно выровнен объект. Объект — это то, что видно: у фотографии, обрезанной обтравочной маской или маской слоя, в расчёт идёт только видимая часть, а тень, обводка и другие стили слоя не учитываются. Фотография, которую двигают отдельно внутри её рамки, прилипает к этой рамке, а к другим снимкам — нет.\n\nПривязка подсказывает и равные отступы. Когда отступ до соседнего объекта становится таким же, как у соседей между собой — неважно, по горизонтали или по вертикали, — объект прилипает, а равные отступы отмечаются розовыми отрезками с числом пикселей. Так же отмечается место ровно посередине между двумя соседями и одинаковый отступ от края холста. Так легко собрать коллаж с одинаковыми промежутками между снимками.\n\nВо время перетаскивания направляющей рядом с указателем показывается её текущий отступ. Направляющая прилипает к краям и серединам холста и объектов, к серединам и равным интервалам между другими направляющими, к серединам промежутков между объектами, а также к симметричным и равным отступам от краёв холста — в том числе от направляющих на перпендикулярной оси. Чтобы на время отключить привязку, удерживайте Ctrl во время перетаскивания.\n\nПункт «Просмотр → Показать границу слоя» обводит тонкой синей рамкой пиксели слоёв, выбранных в панели «Слои», а рамкой посветлее — слой, на строку которого наведён указатель. Так легко найти на снимке, где лежит каждый слой.',
          'Press Ctrl+R to toggle rulers along the edges of the canvas, and drag out from either ruler to place a guide, or choose View → Create Guide to set its orientation, exact position, and color. Guide changes are recorded in History so you can undo them with Ctrl+Z. Press Ctrl+; to hide or show guides, and Ctrl+Shift+; to toggle snapping. Guides and their colors are saved in PSD files with the document, and guides from PSD files made in other programs open with them.\n\nWith snapping on, whatever you drag falls into line by itself: a layer, several selected or linked layers, a selected piece of a layer, a selection outline, the Free Transform box, and a selection, a shape or a text box while you draw it. Its edges and middle stick to the edges and middle of the canvas and to guides, and to the other objects in the image edge to edge and middle to middle, horizontally and vertically at once, and pink lines show what the object is aligned with. An object is what you can see: for a photo cut by a clipping mask or a layer mask only the visible part counts, and shadows, strokes and other layer styles are left out. A photo moved on its own inside its frame sticks to that frame, not to the other photos.\n\nSnapping suggests equal gaps too. When the gap to a neighboring object becomes the same as a gap its neighbors already have, whether across or down, the object sticks there, and the equal gaps are marked with pink segments showing their width in pixels. The spot exactly halfway between two neighbors and an equal distance from the canvas edge are marked the same way, which makes it easy to build a collage with even spacing.\n\nWhile dragging a guide, its current offset is shown beside the pointer. The guide sticks to the edges and middles of the canvas and objects, to midpoints and equal steps between other guides, to gap centers between neighboring objects, and to matching or symmetric canvas margins — including margins set by guides on the perpendicular axis. To turn snapping off for a moment, hold Ctrl while dragging.\n\nView → Show Layer Edges draws a thin blue frame around the pixels of the layers selected in the Layers panel, and a lighter one around the layer whose row you point at, so you can see at a glance where each layer sits in the image.',
        ],
      },
      {
        t: ['Основной и фоновый цвет', 'Foreground and background color'], k: 'X, D',
        d: [
          'Оба цвета отображаются двумя квадратами внизу панели инструментов. Основным цветом рисуют кисть и заливка, им набирается текст и заливаются фигуры, а фоновым обводятся фигуры, работают ластик на слое с закреплённой прозрачностью и расширение холста. Цвета в параметрах «Текста» и «Фигуры» — это те же два цвета: выбранный там цвет появляется в квадрате, и наоборот. Клавиша X меняет цвета местами, D сбрасывает их к чёрному и белому, а клик по любому квадрату открывает палитру выбора цвета.',
          'Your active colors appear as two swatches at the bottom of the toolbar. The Brush, Paint Bucket, and Type tools use the foreground color, and shapes are filled with it; shapes are stroked with the background color, which canvas extension and the Eraser (on transparency-locked layers) use too. The colors in the Type and Shape options are these same two: a color picked there shows in the swatch, and the other way around. Press X to swap them, D to reset to black and white, or click either swatch to open the Color Picker.',
        ],
      },
      {
        t: ['Окна и панели', 'Windows and panels'],
        d: [
          'Окна коррекций и фильтров открываются рядом с изображением и сразу показывают изменения на холсте. Их можно свободно перетаскивать по экрану — редактор запомнит удобное для вас место. Панели справа сворачиваются по клику на заголовок, а ширину самой колонки можно подтянуть за границу.\n\nВ числовые поля — для размеров, отступов, радиусов, масштаба — можно вводить не только числа, но и простые вычисления: наберите, например, «1920*2» или «300+50», и после Enter или перехода к другому полю там окажется результат.\n\nЕсли окна разъехались, команда «Просмотр → Сбросить расположение окон и панелей» вернёт всё в исходный вид. Язык интерфейса выбирается в настройках (Редактирование → Настройки, Ctrl+K).',
          'Adjustment and filter windows open beside the canvas and preview changes live. Drag them wherever they feel most comfortable — PhotoPane remembers where you put them. You can collapse panels on the right by clicking their titles and resize the sidebar by dragging its edge.\n\nNumber fields for sizes, offsets, radii, and zoom also take simple math: type 1920*2 or 300+50, and the result appears when you press Enter or move to another field.\n\nIf things get cluttered, choose View → Reset Window and Panel Layout to restore the defaults. Choose the interface language in Edit → Settings (Ctrl+K).',
        ],
      },
      {
        t: ['Настройки', 'Settings'], k: 'Ctrl+K',
        d: [
          'В окне «Редактирование → Настройки» одним списком собраны параметры самого редактора, и каждый применяется сразу. В группе «Основные» выбирается язык интерфейса, а в десктопной версии — проверка обновлений при запуске и открытие файлов PSD в PhotoPane (в Windows). Там же — тема оформления: тёмная, серая или светлая, и «Размер текста»: обычный, увеличенный или крупный. Он меняет весь текст интерфейса, а значки инструментов и само изображение остаются прежними.\n\nВ «Рабочей области» выбирается «Сетка прозрачности» — клетка под прозрачными участками изображения: светлая, средняя или тёмная (на тёмной лучше всего видны белые и светлые детали, например белый логотип). Здесь же можно включить «Прокрутку рабочей области»: тогда «Рука» сдвигает и снимок, который целиком помещается в окне, — так же далеко, как большой: пока на виду не останется узкая полоска. Там же включается «Масштабирование колёсиком мыши»: колесо будет менять масштаб без Ctrl, а не прокручивать изображение. В группе «Шрифты» — «Разрешить скачивание шрифтов Google Fonts»: шрифты из раздела «Google Fonts» скачиваются с серверов Google, и при скачивании вы передаёте Google свой IP-адрес и название шрифта. Этот флажок включается и тогда, когда в окне вопроса нажимают «Разрешить»; пока он выключен, этот вопрос появляется перед каждым скачиванием. Уже скачанные шрифты работают и без него. В «Производительности» задаётся, сколько шагов хранит история (от 10 до 200: чем меньше, тем меньше памяти уходит на больших снимках), и включается или выключается «Аппаратное ускорение» — работа коррекций, фильтров, ретуши и моделей ИИ на видеокарте. В группе «ИИ» — локальные модели и ключи облачных сервисов.\n\nВ группе «Перенос настроек» кнопка «Экспортировать настройки…» сохраняет их в файл, а «Импортировать настройки…» загружает такой файл — например, на другом компьютере или после переустановки. В файл попадают параметры программы и инструментов, пресеты коррекции, наборы кадрирования, параметры пакетной обработки, тема, размер текста, язык и недавние цвета. Согласие на загрузку шрифтов Google, недавние файлы, расположение окон и панелей и учёт расходов на облачные сервисы остаются на этом компьютере. API-ключи по умолчанию в файл не попадают; если отметить «Включить API-ключи, зашифровав их паролем», они шифруются заданным вами паролем, и при импорте его нужно ввести. В открытом виде ключей в файле не бывает. Пресеты и наборы кадрирования из файла добавляются к вашим (одноимённые заменяются), так что импорт их не удаляет. Перед импортом PhotoPane показывает, что будет заменено, и применяет настройки сразу, без перезапуска.\n\nКнопка «Сбросить все настройки» возвращает всё к исходному виду, но оставляет загруженные модели ИИ, ключи облачных сервисов и сохранённые пресеты.',
          'Edit → Settings gathers the editor\'s own options in one list, and each one applies right away. In General, choose the interface language and, in the desktop app, whether to check for updates at startup and whether PSD files open in PhotoPane (on Windows). The theme is there too: Dark, Gray, or Light, and Text size: Normal, Large, or Extra large. It changes all the text of the interface, while the tool icons and the image itself stay as they are.\n\nIn Workspace, choose the Transparency grid, the checkerboard shown under transparent areas: Light, Medium, or Dark (white and light parts, such as a white logo, stand out best on Dark). There you can also turn on Workspace scrolling so the Hand can move even a small image that fits in the window, as far as a large one (until only a narrow strip of it stays in view), and Zoom with scroll wheel so the wheel zooms without Ctrl instead of scrolling the image. Under Fonts, Allow downloading Google Fonts lets PhotoPane download fonts from the Google Fonts list from Google\'s servers (when downloading, you send Google your IP address and the name of the font). It also turns on when you click Allow in the question; while it\'s off, that question appears before every download. Fonts you\'ve already downloaded keep working without it. In Performance, set how many steps History keeps (10 to 200; fewer steps use less memory on large images) and turn Hardware acceleration on or off: it runs adjustments, filters, retouching, and AI models on the graphics card. The AI group holds the local models and the cloud service keys.\n\nUnder Transfer Settings, Export Settings… saves them to a file and Import Settings… loads such a file, for example on another computer or after reinstalling. The file holds the app and tool options, Adjust presets, crop presets, batch processing options, the theme, the text size, the language, and recent colors. Your answer about Google Fonts downloads, recent files, the window and panel layout, and the record of cloud spending stay on this computer. API keys are left out by default; if you turn on the option to include them, they\'re encrypted with a password you set, and you\'ll need it to import them. The file never holds a key in plain text. Presets and crop presets from the file are added to yours (ones with the same name are replaced), so an import never deletes them. Before importing, PhotoPane shows what will be replaced, and the settings apply right away, with no restart.\n\nReset All Settings returns everything to its defaults but keeps downloaded AI models, cloud service API keys, and saved presets.',
        ],
      },
    ],
  },
  {
    id: 'tools', t: ['Инструменты', 'Tools'],
    intro: [
      'Настройки выбранного инструмента всегда отображаются в верхней панели под главным меню. При работе с кистями те же параметры можно быстро открыть прямо на холсте правым кликом мыши, а клавиши [ и ] удобно меняют размер кисти на лету.\n\nИнструмент, которым вы не пользуетесь, можно убрать с панели: щёлкните по нему правой кнопкой мыши и выберите «Скрыть с панели инструментов». Скрытые инструменты собираются под кнопкой «•••» в конце панели — там их можно выбрать или вернуть на место, а их клавиши работают как прежде. Пока выбран скрытый инструмент, его кнопка появляется после «•••»; правый клик по ней открывает меню с пунктами «Вернуть на панель инструментов» и «Показать справку».\n\nВ обоих меню пункт «Показать справку» открывает это окно на описании инструмента.',
      'Options for the active tool appear in the bar right below the menus. When using brush tools, you can also right-click anywhere on the canvas to adjust settings on the spot, and press [ or ] to change the brush size.\n\nTo tidy up the toolbar, right-click a tool you don\'t use and choose Hide from Toolbar. Hidden tools are gathered under the ••• button at the end of the toolbar, where you can pick them or show them again, and their keys keep working. While a hidden tool is selected, its button appears after •••; right-click it for a menu with Return to Toolbar and Show Help.\n\nIn both menus, Show Help opens this window at the tool\'s description.',
    ],
    items: [
      {
        id: 'tool.move', t: ['Перемещение', 'Move'], k: 'V',
        d: [
          'Перетаскивает слои на холсте. По умолчанию включён флажок «Автовыбор слоя»: при наведении на объект подсвечивается граница слоя, который будет перемещён, а во время самого перетаскивания рамка скрывается, чтобы не мешать примерке. Если снять «Автовыбор слоя», инструмент двигает только выделенный слой (или несколько выделенных), а щелчок с Ctrl по-прежнему выбирает слой под курсором.\n\nЕсли в меню «Просмотр» включена «Привязка», слой прилипает к краям и серединам других объектов, холста и к направляющим, а ещё к местам, где отступы между объектами получаются равными; розовые линии и отметки с числом пикселей показывают, к чему именно. С зажатым Shift слой движется строго по горизонтали или по вертикали, а Ctrl, нажатый уже во время перетаскивания, на время отключает привязку.\n\nСтрелки на клавиатуре сдвигают слой на 1 пиксель, а вместе с Shift — на 10. В верхней панели также есть кнопки выравнивания по краям и центру холста (или выделения), поворота и отражения.\n\nЧтобы скопировать слой в другой документ, перетащите его на вкладку этого документа и отпустите: как только вкладка подсветилась, она готова принять слой. Копия встанет по центру, а с зажатым Shift — на то же место. Если задержать курсор на вкладке, документ откроется, и слой можно отпустить уже над его холстом. А если отпустить слой на «+» или на пустой вкладке, из него получится новый документ размером с видимое содержимое слоя (вместе с тенью и обводкой стиля), без фона. Когда есть выделение, копируются только выделенные пиксели. Исходный документ не изменится.',
          'Moves layers on the canvas. Auto-Select is on by default: hovering over an object highlights the boundary of the layer that will be moved, and the frame hides while you drag so you can position the object cleanly. Turning Auto-Select off moves only the selected layer (or layers), while holding Ctrl when clicking still picks the layer under the pointer.\n\nWith View → Snap on, the layer sticks to the edges and middles of other objects, the canvas, and guides, and to the places where the gaps between objects come out equal; pink lines and marks with the width in pixels show what it has stuck to. Hold Shift to move straight across or straight down, and press Ctrl once the drag has begun to turn snapping off for the moment.\n\nUse the arrow keys to nudge a layer by 1 px, or hold Shift to move in 10 px steps. The options bar also includes quick buttons to align, rotate, and flip the layer relative to the canvas or active selection.\n\nTo copy a layer into another document, drag it onto that document\'s tab and release: as soon as the tab lights up, it is ready to take the layer. The copy is centered, or keeps the same position if you hold Shift. Hold the layer over the tab a moment and its document is shown, so you can release over its canvas instead. Release over + or over an empty tab to make a new document from the layer, the size of what it shows (its style\'s shadow and stroke included), with no background. With an active selection, only the selected pixels are copied. The original document stays unchanged.',
        ],
      },
      {
        id: 'tool.marquee', t: ['Выделение', 'Marquee'], k: 'M',
        d: [
          'Выделяет прямоугольную или эллиптическую область. Если во время рисования зажать Shift, получится ровный квадрат или круг, а с Alt область будет строиться из центра. Параметр «Растушёвка» делает границу выделения мягкой.\n\nВ панели параметров можно переключать режим выделения: новое, добавление (Shift), вычитание (Alt) и пересечение (Shift+Alt). Готовый контур можно аккуратно подровнять стрелками.',
          'Selects a rectangular or elliptical area. Hold Shift while dragging to constrain the shape to a square or circle, and hold Alt to draw outward from the center. Set a Feather value to soften the selection edge.\n\nChoose how new selections combine in the options bar — new, add (Shift), subtract (Alt), or intersect (Shift+Alt) — and use the arrow keys to nudge the selection outline.',
        ],
      },
      {
        id: 'tool.lasso', t: ['Лассо', 'Lasso'], k: 'L',
        d: [
          'Выделяет области произвольной формы и работает в трёх режимах. Обычным лассо можно обвести нужный участок от руки, удерживая кнопку мыши. Прямолинейное строит контур из отрезков по кликам, а с зажатым Shift выравнивает линии с шагом 45°. Магнитное само находит границы: кликните на краю объекта и ведите курсор вдоль него — линия будет притягиваться к контрастному переходу.\n\nЕсли в прямолинейном или магнитном режиме вы промахнулись с точкой, начинать заново не придётся: зажмите Ctrl и перетащите любую уже поставленную точку на нужное место. В магнитном режиме соседние участки контура при этом сразу перестроятся вдоль границы. Чтобы замкнуть выделение, нажмите Enter, сделайте двойной клик или кликните по первой точке. Backspace или Ctrl+Z удаляет последнюю точку, а Esc отменяет начатый контур. Если контур замкнулся случайно, сразу нажмите Ctrl+Z: выделение отменится, а контур снова откроется со всеми точками, и его можно продолжить.',
          'Selects freeform areas in three modes. With the freehand lasso, hold down the mouse button and trace around the area you want. The polygonal lasso connects clicks with straight segments, and holding Shift snaps them to 45° increments. The magnetic lasso follows edges for you: click on the border of an object and guide the cursor along it — the line will automatically snap to the strongest contrast.\n\nIf you misplace a point in polygonal or magnetic mode, you don\'t have to start over: hold Ctrl and drag any existing point into place, and in magnetic mode the adjacent segments will re-snap to the edge on their own. To close the selection, press Enter, double-click, or click back on the starting point. Backspace or Ctrl+Z removes the last point, and Esc cancels the outline. If an outline closes by accident, press Ctrl+Z right away: the selection is undone and the outline opens again with all its points, ready to continue.',
        ],
      },
      {
        id: 'tool.wand', t: ['Волшебная палочка', 'Magic Wand'], k: 'W',
        d: [
          'Одним кликом выделяет область близких по цвету пикселей. «Допуск» определяет, насколько сильно оттенки могут отличаться от выбранной точки. Если включён флажок «Смежные пиксели», выделятся только соприкасающиеся участки; если снять его — совпадения найдутся по всему изображению. Флажок «Образец со всех слоёв» заставляет инструмент учитывать всю видимую картинку, а не только активный слой.',
          'Selects an area of similar color with a single click. Tolerance controls how wide a range of shades gets included. Turn on Contiguous to limit the selection to connected pixels, or uncheck it to pick up matching colors across the entire image. Enable Sample All Layers to evaluate the visible composite rather than just the active layer.',
        ],
      },
      {
        id: 'tool.crop', t: ['Кадрирование', 'Crop'], k: 'C',
        d: [
          'Обрезает или расширяет изображение с помощью рамки и сетки третей. В списке пропорций можно выбрать свободное кадрирование, исходное соотношение сторон, популярные форматы, точный размер в пикселях (итог автоматически подгонится под него) или сохранить собственные наборы. Через пункт «Редактировать наборы» в конце списка (или кнопку с карандашом на панели параметров) свои наборы можно переименовать, изменить, переставить или удалить.\n\nКогда вы тянете край или угол рамки, Shift сохраняет её пропорции, а Alt меняет размер относительно центра: противоположная сторона сдвигается на столько же в другую сторону. Новая рамка с зажатым Alt рисуется от центра.\n\nРамку можно вытянуть за пределы холста — новое пространство станет прозрачным, зальётся фоновым цветом, заполнится с учётом содержимого прямо на вашем компьютере (классическим алгоритмом или локальной нейросетью) или дорисуется облачным ИИ. Если снять галочку «Удалить отсечённые пиксели», обрезанные края слоёв сохранятся за пределами кадра.\n\nЕсли в меню «Просмотр» включена «Привязка», рамка прилипает к краям и центру холста и к направляющим. Когда вокруг содержимого есть прозрачные поля, рамка прилипает ещё и к его границе — к крайним непрозрачным пикселям с каждой стороны, так что прозрачные поля легко отрезать точно по краю. Enter или двойной клик применяют кадрирование, Esc убирает рамку, а стрелки сдвигают её.',
          'Trims or expands the canvas using a crop frame with a rule-of-thirds grid. From the ratio menu, choose freeform cropping, the original aspect ratio, standard presets, exact pixel dimensions (which scale the result to match), or save custom presets of your own. Edit Presets at the end of the menu (or the pencil button in the options bar) lets you rename, adjust, reorder, or delete them.\n\nWhile you drag an edge or a corner of the frame, hold Shift to keep its proportions, or Alt to resize it from the center: the opposite side moves by the same amount the other way. A new frame drawn with Alt held grows from its center.\n\nYou can also drag the frame past the canvas edges and fill the new space with transparency, the background color, local content-aware fill (the classic algorithm or a local neural network), or cloud AI generative fill. Uncheck Delete Cropped Pixels if you want to keep cut-off layer areas intact outside the frame.\n\nWith View → Snap on, the frame sticks to the edges and center of the canvas and to guides. When there are transparent margins around the content, it also sticks to where the content ends (the outermost pixels on each side that are not transparent), so the margins are easy to trim off exactly. Press Enter or double-click to apply, Esc to clear the frame, and use the arrow keys to nudge it.',
        ],
      },
      {
        id: 'tool.perspCrop', t: ['Кадрирование перспективы', 'Perspective Crop'],
        d: [
          'Выравнивает объекты, снятые под углом — например, страницу документа, картину на стене или экран. Перетащите четыре угла рамки на углы объекта и нажмите Enter или дважды кликните внутри рамки, чтобы развернуть его в ровный прямоугольник. Рамка остаётся выпуклой. Если потянуть угол за диагональ, он скользит вдоль неё.',
          'Straightens subjects photographed at an angle, such as documents, paintings, or screens. Drag the four corner handles onto the corners of the object, then press Enter or double-click inside the frame to flatten it into a clean rectangle. The frame stays convex. Drag a corner past the opposite diagonal and it slides along it.',
        ],
      },
      {
        id: 'tool.eyedropper', t: ['Пипетка', 'Eyedropper'], k: 'I',
        d: [
          'Берёт цвет прямо с изображения: обычный клик задаёт основной цвет, а Alt+клик — фоновый. В параметрах можно выбрать, считывать ли одну точку или усреднять область 3×3 или 5×5 пикселей, а также брать образец со всех видимых слоёв. Во время рисования кистью пипетка всегда под рукой — достаточно зажать Alt.',
          'Samples a color directly from the canvas: click to set the foreground color, or Alt+click to set the background color. In the options bar, choose between a single point or a 3×3 or 5×5 average, and decide whether to sample all visible layers. When using a brush, hold Alt anytime to sample a color on the fly.',
        ],
      },
      {
        id: 'tool.heal', t: ['Точечная восстанавливающая кисть', 'Spot Healing Brush'], k: 'J',
        d: [
          'Быстро убирает пятна, пылинки, несовершенства кожи и небольшие лишние детали. Просто закрасьте дефект: как только вы отпустите кнопку мыши, область заполнится подходящей текстурой из окружения и аккуратно подстроится по цвету. Лучше всего работает кисть чуть крупнее самого дефекта.',
          'Quickly removes dust, blemishes, spots, and small distractions. Paint over the flaw and release the mouse button — PhotoPane fills the area with matching nearby texture and blends the color seamlessly. For the cleanest results, pick a brush slightly larger than the spot.',
        ],
      },
      {
        id: 'tool.brush', t: ['Кисть', 'Brush'], k: 'B',
        d: [
          'Рисует основным цветом. Вы можете настроить размер ([ и ]), жёсткость краёв (Shift+[ и Shift+]), общую непрозрачность мазка и нажим — то есть сколько краски ложится за один проход. Для графического планшета есть опция «Нажим пера влияет на размер». Чтобы провести ровную линию от последней точки, кликните с зажатым Shift, а Alt временно включит пипетку.',
          'Paints with the foreground color. Adjust the size ([ and ]), edge hardness (Shift+[ and Shift+]), overall stroke opacity, and flow — how much paint builds up with each pass. If you use a drawing tablet, turn on Pen Pressure Controls Size. Hold Shift and click to draw a straight line from the last point, or hold Alt to sample a color.',
        ],
      },
      {
        id: 'tool.replace', t: ['Замена цвета', 'Color Replacement'],
        d: [
          'Перекрашивает выбранный цвет под кистью в основной, сохраняя объём и светотень — удобно, чтобы изменить цвет одежды или глаз, не задевая всё вокруг. «Допуск» задаёт, насколько близкие оттенки попадут под замену, а режим образца определяет, брать ли исходный цвет непрерывно под курсором или зафиксировать его один раз в начале мазка.',
          'Recolors matching shades under the brush to your foreground color while preserving lighting and shading — great for changing the color of clothing or eyes without affecting surrounding areas. Tolerance controls how wide a range of shades gets replaced, and the sampling mode chooses whether to keep picking up colors continuously or lock onto the color where your stroke began.',
        ],
      },
      {
        id: 'tool.stamp', t: ['Штамп', 'Clone Stamp'], k: 'S',
        d: [
          'Копирует фрагмент изображения из одного места в другое. Сначала кликните с зажатым Alt, чтобы указать источник, а затем закрашивайте нужную область. Флажок «Выравн.» заставляет источник смещаться вместе с кистью от мазка к мазку, а «Образец со всех слоёв» берёт текстуру со всей видимой картинки. Ещё до клика кисть показывает ровно то, что нарисует клик (с жёсткостью и непрозрачностью кисти), а там, откуда берётся образец, виден маленький крестик.',
          'Copies pixels from one part of the image to another. Start by Alt+clicking to set your source point, then paint where you want to duplicate it. Aligned keeps the source moving relative to your cursor across strokes, and Sample All Layers pulls from the entire visible image. Before you click, the brush shows exactly what a click will paint (with the hardness and opacity of the brush), with a small cross where the sample comes from.',
        ],
      },
      {
        id: 'tool.eraser', t: ['Ластик', 'Eraser'], k: 'E',
        d: [
          'Стирает пиксели активного слоя до прозрачности, а на маске слоя работает так же, как чёрная кисть — скрывает выбранные участки. Параметры размера, жёсткости и непрозрачности устроены так же, как у кисти. Если у слоя закреплены прозрачные пиксели, ластик не стирает их, а закрашивает фоновым цветом.',
          'Erases pixels on the active layer to transparency — or hides areas when painting on a layer mask. Its size, hardness, and opacity controls work just like the Brush tool. If a layer has transparent pixels locked, the Eraser paints with the background color instead.',
        ],
      },
      {
        id: 'tool.gradient', t: ['Градиент', 'Gradient'], k: 'G',
        d: [
          'Создаёт плавный линейный или радиальный переход от основного цвета к фоновому либо к прозрачности. Протяните линию на холсте, чтобы задать направление и длину перехода; зажатый Shift выравнивает угол с шагом 45°, а галочка «Инверсия» меняет цвета местами. Если активно выделение, градиент ложится только внутри него.',
          'Creates a smooth linear or radial transition from the foreground color to the background color or to transparency. Drag across the canvas to set the direction and length of the blend — hold Shift to snap to 45° angles, or check Reverse to flip the colors. When a selection is active, the gradient stays inside it.',
        ],
      },
      {
        id: 'tool.bucket', t: ['Заливка', 'Paint Bucket'],
        d: [
          'Заполняет область близких по цвету пикселей основным цветом. Параметры «Допуск», «Сглаживание», «Смежные пиксели» и «Образец со всех слоёв» работают точно так же, как у «Волшебной палочки».',
          'Fills an area of similar colors with the foreground color. Its Tolerance, Anti-alias, Contiguous, and Sample All Layers options work the same way as the Magic Wand.',
        ],
      },
      {
        id: 'tool.blur', t: ['Размытие, резкость и палец', 'Blur, Sharpen, and Smudge'], k: 'R',
        d: [
          'Три кисти для локальной доработки: «Размытие» мягко сглаживает детали, «Резкость» подчёркивает контуры, а «Палец» растягивает и смешивает пиксели вдоль движения курсора. Ползунок «Интенсивность» задаёт силу одного прохода, а повторные мазки постепенно усиливают эффект.\n\nКлавиша R выбирает «Размытие»; «Резкость» и «Палец» выбираются кнопками на панели инструментов.',
          'Three brushes for local touch-ups: Blur softens details, Sharpen accentuates edges, and Smudge pushes and blends pixels along your stroke. Strength controls how much each pass changes the image, and going over an area again builds up the effect.\n\nPress R for Blur; choose Sharpen and Smudge with their buttons in the toolbar.',
        ],
      },
      {
        id: 'tool.dodge', t: ['Осветлитель и затемнитель', 'Dodge and Burn'], k: 'O',
        d: [
          'Локально осветляют или затемняют отдельные участки снимка, как при классической фотопечати. Выберите в «Диапазоне» тени, средние тона или света, чтобы воздействовать только на нужную часть яркости, а «Экспонирование» определит силу эффекта за один проход.\n\nКлавиша O выбирает «Осветлитель»; «Затемнитель» выбирается кнопкой на панели инструментов.',
          'Selectively lighten or darken parts of a photo, inspired by traditional darkroom techniques. Pick Shadows, Midtones, or Highlights under Range to target specific brightness levels, and use Exposure to control the strength of each pass.\n\nPress O for Dodge; choose Burn with its button in the toolbar.',
        ],
      },
      {
        id: 'tool.text', t: ['Текст', 'Type'], k: 'T',
        d: [
          'Кликните на холсте, чтобы набрать строку текста, или протяните рамку для абзаца с переносом строк. В панели параметров доступны системные шрифты и коллекция Google Fonts с поддержкой кириллицы, а также начертание, размер, цвет, курсив, подчёркивание, зачёркивание, выравнивание, интерлиньяж и межбуквенный интервал.\n\nЦвет текста — это основной цвет. Когда курсор стоит в тексте, основной цвет становится цветом букв в этом месте (при выделении — первой выделенной буквы), а новый основной цвет, выбранный в параметрах или на панели инструментов, перекрашивает выделенные буквы или, если ничего не выделено, весь текст. Когда текст не редактируется, основной цвет — это цвет следующего текста, а готовые тексты он не меняет: чтобы перекрасить текст, кликните в него.\n\nШрифты Google Fonts скачиваются с серверов Google, когда вы выбираете шрифт в списке, нажимаете «Скачать все» или соглашаетесь скачать шрифты открытого файла PSD. Сначала PhotoPane спросит разрешения: при скачивании вы передаёте Google свой IP-адрес и название шрифта. После «Разрешить» этот вопрос больше не задаётся; после «Не разрешать» ничего не скачивается, а при следующей попытке вопрос появится снова. Сам список шрифтов в интернет не обращается — названия нарисованы заранее и хранятся в программе, — а скачанный шрифт дальше работает без интернета. Разрешение включается и отзывается в «Настройках», в группе «Шрифты».\n\nТекст остаётся редактируемым слоем: чтобы внести правки позже, просто кликните по нему инструментом «Текст». Завершить ввод можно клавишами Esc или Ctrl+Enter.',
          'Click the canvas to add a line of text, or drag out a frame for a wrapping paragraph. The options bar gives you access to system fonts and Google Fonts, along with weight, size, color, italic, underline, strikethrough, alignment, leading, and tracking.\n\nThe text color is the foreground color. With the cursor in a text, the foreground color becomes the color of the letters there (of the first selected letter, when some are selected), and a new foreground color, picked in the options or in the toolbar, recolors the selected letters, or the whole text when nothing is selected. When no text is being edited, the foreground color is the color of the next text and leaves finished texts as they are: to recolor a text, click into it.\n\nGoogle Fonts are downloaded from Google\'s servers when you pick a font in the list, click Download all, or agree to download the fonts of a PSD file you\'ve opened. Before downloading, PhotoPane asks for your permission: when downloading, you send Google your IP address and the name of the font. After Allow, this question isn\'t asked again; after Don\'t Allow, nothing is downloaded, and you\'ll be asked again next time. The font list itself never goes online — the names are drawn in advance and kept in the app — and a downloaded font works without an internet connection from then on. You can turn the permission on or off in Settings, under Fonts.\n\nText remains an editable layer — click it again with the Type tool anytime to make changes. Press Esc or Ctrl+Enter when you\'re finished.',
        ],
      },
      {
        id: 'tool.shape', t: ['Фигура', 'Shape'], k: 'U',
        d: [
          'Рисует прямоугольник (при желании со скруглёнными углами), эллипс, треугольник или линию. Фигура заливается основным цветом и обводится фоновым, а линия рисуется основным: оба цвета можно выбрать и на панели параметров, и в квадратах на панели инструментов. По умолчанию фигура ложится на текущий слой, так что на одном слое можно собрать несколько фигур; переключатель на панели параметров позволяет рисовать каждую на новом слое. Во время рисования Shift сохраняет правильные пропорции, а Alt строит фигуру от центра.',
          'Draws a rectangle (with optional rounded corners), ellipse, triangle, or line. A shape is filled with the foreground color and stroked with the background color, and a line is drawn in the foreground color: pick either one in the options bar or in the toolbar swatches. By default the shape goes onto the current layer, so several shapes can share one layer; a switch in the options bar draws each one on a new layer instead. Hold Shift to keep proportions even, and hold Alt to draw from the center.',
        ],
      },
      {
        id: 'tool.hand', t: ['Рука', 'Hand'], k: 'H',
        d: [
          'Позволяет свободно перетаскивать холст по окну, когда изображение увеличено. Его можно увести далеко за край окна: на виду всегда остаётся узкая полоска. Двойной клик по холсту этим инструментом вписывает картинку целиком в экран. В любой момент «Руку» можно временно включить, просто зажав пробел.\n\nЕсли в настройках включить «Прокрутку рабочей области», «Рука» так же сдвигает и снимок, который целиком помещается в окне.',
          'Pans around a zoomed-in canvas, far past the edges of the window: a narrow strip of the image always stays in view. Double-click the canvas with the Hand tool to fit the entire image on screen. You can also access it temporarily from any tool by holding Space.\n\nWith Workspace scrolling turned on in Settings, the Hand moves an image that fits entirely in the window the same way.',
        ],
      },
    ],
  },
  {
    id: 'selection', t: ['Выделение', 'Selection'],
    intro: [
      'Активное выделение ограничивает область работы кистей, заливок, коррекций и фильтров. Перечисленные ниже команды доступны по правому клику на холсте (когда выбран инструмент выделения) и через горячие клавиши.',
      'An active selection limits where brushes, fills, adjustments, and filters take effect. You can reach the commands below from the right-click menu on the canvas (with a selection tool active) or with their keyboard shortcuts.',
    ],
    items: [
      {
        t: ['Всё, отменить, снова и инверсия', 'All, deselect, reselect, and inverse'], k: 'Ctrl+A, Ctrl+D, Ctrl+Shift+I',
        d: [
          'Ctrl+A выделяет весь холст, Ctrl+D снимает выделение, а Ctrl+Shift+D возвращает последнее снятое выделение. Сочетание Ctrl+Shift+I инвертирует область, выделяя всё, что раньше оставалось снаружи.',
          'Press Ctrl+A to select the entire canvas, Ctrl+D to deselect, or Ctrl+Shift+D to bring back your last selection. Ctrl+Shift+I inverts the selection so everything outside it becomes selected instead.',
        ],
      },
      {
        t: ['Растушёвка, расширить, сжать и сгладить', 'Feather, expand, contract, and smooth'], k: 'Shift+F6',
        d: [
          'Эти команды помогают аккуратно доработать границу выделения. «Растушёвка» делает край мягким, «Расширить» и «Сжать» сдвигают границу наружу или внутрь на заданное число пикселей, а «Сгладить» убирает резкие зубцы и мелкие неровности.',
          'Fine-tune the border of an active selection: Feather softens the edge, Expand and Contract grow or shrink the boundary by a set number of pixels, and Smooth rounds off jagged corners and tiny bumps.',
        ],
      },
      {
        t: ['Загрузить пиксели слоя', 'Load layer pixels'],
        d: [
          'Создаёт выделение точно по непрозрачным пикселям текущего слоя. Того же результата можно добиться быстрее — кликнув с зажатым Ctrl по миниатюре слоя в панели «Слои».',
          'Creates a selection matching the opaque pixels of the current layer. You can also do this in one click by holding Ctrl and clicking the layer\'s thumbnail in the Layers panel.',
        ],
      },
      {
        t: ['Трансформировать выделенную область', 'Transform selection'],
        d: [
          'Позволяет масштабировать, поворачивать и искажать сам контур выделения, не изменяя пиксели на слое.',
          'Scales, rotates, and distorts the selection outline itself without modifying any pixels on the layer.',
        ],
      },
      {
        t: ['Новый слой копированием и вырезанием', 'Layer via copy and via cut'], k: 'Ctrl+J, Ctrl+Shift+J',
        d: [
          'Переносит выделенный фрагмент на новый отдельный слой — копируя его (Ctrl+J) или вырезая из исходного слоя (Ctrl+Shift+J).',
          'Moves the selected area onto its own new layer — either by copying it (Ctrl+J) or cutting it out of the original layer (Ctrl+Shift+J).',
        ],
      },
      {
        t: ['Выполнить заливку и обводку', 'Fill and stroke'], k: 'Shift+F5',
        d: [
          'Команда «Выполнить заливку» заполняет выделение выбранным цветом, белым, чёрным, 50 % серого или в режиме «С учётом содержимого» — в этом случае редактор сам достраивает область из окружающей текстуры (классическим алгоритмом или локальной нейросетью), что позволяет легко убрать лишний объект. Для быстрой заливки без окна есть Alt+Backspace (основным цветом) и Ctrl+Backspace (фоновым).\n\n«Выполнить обводку» обводит контур выделения линией нужной толщины и цвета — внутри, по центру или снаружи границы.',
          'Fill lets you fill a selection with a color, white, black, 50% gray, or Content-Aware fill — which rebuilds the area from surrounding textures (with the classic algorithm or a local neural network) to cleanly remove unwanted objects. For instant fills without opening the dialog, press Alt+Backspace (foreground color) or Ctrl+Backspace (background color).\n\nStroke draws a border along the selection outline at your chosen width and color — inside, centered on, or outside the edge.',
        ],
      },
      {
        t: ['Выделить объект (ИИ)', 'Select Subject (AI)'],
        d: [
          'Автоматически находит главный объект на снимке — человека, животное или вещь — и выделяет его. Работает локально или через облачный Stability AI.\n\nЕсли нужен не главный объект, грубо обведите нужный любым инструментом выделения, нажмите внутри правой кнопкой мыши и выберите «Выделить объект в этой области»: поиск пойдёт только внутри выделения.',
          'Automatically detects the main subject of a photo — a person, animal, or object — and creates a selection around it. Runs locally or with cloud Stability AI.\n\nTo pick out a different object, draw a rough selection around it with any selection tool, right-click inside, and choose Select Subject in This Area: only the selected area is searched.',
        ],
      },
    ],
  },
  {
    id: 'layers', t: ['Слои', 'Layers'],
    intro: [
      'Каждый слой — это отдельный прозрачный лист поверх нижних, поэтому элементы композиции можно править независимо друг от друга. Кнопки внизу панели связывают слои, открывают стиль слоя, добавляют маску, создают группу, новый слой или дубликат и удаляют выбранное. Полный список действий со слоем всегда доступен по правому клику.',
      'Each layer sits like a transparent sheet stacked on top of the ones below it, letting you edit parts of an image independently. The buttons at the bottom of the Layers panel link layers, open Layer Style, add a mask, create a group or new layer, duplicate, and delete. Right-click any layer to see all of its commands.',
    ],
    items: [
      {
        t: ['Порядок и видимость', 'Order and visibility'], k: 'Ctrl+[, Ctrl+]',
        d: [
          'Чтобы изменить порядок слоёв, перетащите их мышкой в списке или используйте сочетания Ctrl+[ и Ctrl+] (с зажатым Shift слой сразу переносится в самый низ или наверх). Слой из списка можно перетащить и на панель вкладок: на вкладке другого документа он скопируется в этот документ, а на «+» или на пустой вкладке станет новым документом. Значок глаза слева временно скрывает слой, а двойной клик по названию позволяет переименовать его. Выбрать сразу несколько слоёв можно с помощью Ctrl+клик или Shift+клик. Если на холсте нет выделения, клавиша Delete (или Backspace) удаляет выбранные слои. Дубликат, вставка и очистка стиля, растрирование в контекстном меню слоя тоже действуют на все выбранные слои сразу, а обтравочная маска — на все, кроме нижнего из них: он остаётся основой. На все выбранные слои действуют и перетаскивание в списке и на кнопки внизу панели, «Свободное трансформирование», кнопки поворота и отражения слоя, Ctrl+[ и Ctrl+], а также режим наложения, непрозрачность и закрепление прозрачных пикселей. Фильтры, коррекции, «Стиль слоя», команды маски, заливка, обводка, «Вырезать», а при выделении на холсте — Delete и новый слой копированием или вырезанием (Ctrl+J, Ctrl+Shift+J) работают с одним слоем, поэтому, пока выбрано несколько, они недоступны. Чтобы быстрее находить нужное в длинном списке, слои и группы можно пометить цветом: правый клик → «Цвет»; метка сохраняется в PSD. Кнопка с цепочкой внизу панели связывает выбранные слои: перетаскивание и стрелки инструмента «Перемещение», «Свободное трансформирование» и кнопки поворота и отражения слоя действуют на связанные слои вместе, даже когда выбран только один из них; та же кнопка отвязывает их, а связь сохраняется в PSD. Цепочка в строке отмечает связанные слои, которые перемещаются вместе с выбранными; выбрать слой вместе со всеми связанными с ним можно через правый клик → «Выделить связанные слои».',
          'Drag layers in the list to reorder them, or press Ctrl+[ and Ctrl+] to move a layer down and up (add Shift to jump all the way to the bottom or top). You can also drag a layer from the list onto the tab bar: dropped on another document\'s tab, it is copied into that document; dropped on + or on an empty tab, it becomes a new document. Click the eye icon to toggle visibility, double-click a name to rename it, and use Ctrl+click or Shift+click to select multiple layers. With no selection on the canvas, Delete (or Backspace) deletes the selected layers. Duplicate, Paste Layer Style, Clear Layer Style and Rasterize in the layer\'s right-click menu act on all the selected layers at once too, and the clipping mask on all but the lowest of them, which stays the base. Dragging in the list and onto the buttons at the bottom of the panel, Free Transform, the layer rotate and flip buttons, Ctrl+[ and Ctrl+], and the blend mode, opacity and lock act on all the selected layers too. Filters, corrections, Layer Style, the mask commands, Fill, Stroke, Cut, and, with a selection on the canvas, Delete and Layer via Copy or Cut (Ctrl+J, Ctrl+Shift+J) work on one layer, so they are unavailable while several are selected. To find things faster in a long list, mark layers and groups with a color label: right-click → Color; the label is kept in PSD files. The chain button at the bottom of the panel links the selected layers: dragging and the arrow keys with the Move tool, Free Transform, and the layer rotate and flip buttons act on linked layers together even when only one of them is selected; the same button unlinks them, and the link is kept in PSD files. A chain on a row marks the linked layers that move with the selected ones; to select a layer with all the layers linked with it, right-click → Select Linked Layers.',
        ],
      },
      {
        t: ['Режим наложения, непрозрачность и закрепление', 'Blend mode, opacity, and lock'], k: '/',
        d: [
          'Эти элементы находятся над списком слоёв. Режим наложения определяет, как слой смешивается с тем, что лежит под ним: «Умножение» затемняет и убирает белый цвет, «Экран» осветляет и убирает чёрный, «Перекрытие» и «Мягкий свет» усиливают контраст, а «Цветность» и «Яркость» переносят только цвет или только светотень.\n\nПолзунок «Непрозрачность» регулирует видимость слоя от 0 до 100 %. Значок замка закрепляет прозрачные пиксели — после этого кисти и заливки будут действовать только на уже закрашенных участках слоя.',
          'These controls sit right above the layer list. Blend modes decide how a layer mixes with what\'s underneath: Multiply darkens and drops out white, Screen lightens and drops out black, Overlay and Soft Light boost contrast, and Color and Luminosity apply only the layer\'s color or brightness.\n\nOpacity controls how solid the layer appears from 0% to 100%. The lock icon locks transparent pixels so brushes and fills only affect areas that already have pixels.',
        ],
      },
      {
        t: ['Маска слоя', 'Layer mask'],
        d: [
          'Позволяет прятать части слоя, не стирая их безвозвратно: чёрный цвет на маске скрывает изображение, белый показывает, а оттенки серого делают его полупрозрачным. Нажмите кнопку маски внизу панели, чтобы добавить её — если в этот момент есть выделение, маска сразу создастся по нему.\n\nКлик по миниатюре маски переключает рисование на неё, Ctrl+клик загружает маску как выделение, а Shift+клик временно отключает её. Пока выбрана маска, правка идёт по ней, а пиксели слоя остаются как есть: «Заливка», «Волшебная палочка» и «Пипетка» (без галочки «Образец со всех слоёв» или в режиме «Текущий слой») работают по оттенкам маски, «Перемещение» с выделением сдвигает выделенный участок маски, «Копировать» и «Вырезать» берут маску как картинку в оттенках серого, «Выполнить заливку» и «Выполнить обводку» рисуют на маске. Коррекция и фильтры, «Внешний канал» и «Свободное трансформирование» тоже меняют маску (трансформирование — то, что на ней нарисовано, или выделенный участок), «Штамп» переносит её оттенки, а «Размытие», «Резкость», «Палец», «Осветлитель» и «Затемнитель» помогают доработать края. Команды, которые меняют только цвет, а также «Замена цвета» и «Точечная восстанавливающая кисть» на маске недоступны. Delete без выделения удаляет саму маску, а с выделением скрывает выделенную область. Всё это работает и с маской группы. Остальные команды — показать или скрыть всё, применить или удалить маску — собраны в контекстном меню слоя.',
          'Hides parts of a layer without permanently erasing pixels: painting black on a mask conceals the layer, white reveals it, and shades of gray make it semi-transparent. Click the mask button at the bottom of the panel to add one — if you have an active selection, the mask automatically matches it.\n\nClick the mask thumbnail to paint on it, Ctrl+click it to load the mask as a selection, or Shift+click to temporarily disable it. While the mask is chosen, edits go to it and the layer\'s pixels stay as they are: the Paint Bucket, Magic Wand and Eyedropper (with Sample All Layers off, or on Current Layer) read the mask\'s shades, the Move tool with a selection moves the selected part of the mask, Copy and Cut take the mask as a grayscale picture, and Fill and Stroke paint on the mask. Adjustments and filters, Apply Image and Free Transform change the mask too (Free Transform: what is drawn on it, or the selected part), the Clone Stamp copies its shades, and Blur, Sharpen, Smudge, Dodge and Burn help refine its edges. Commands that only change colors, Color Replacement and the Spot Healing Brush are not available on a mask. With no selection, Delete deletes the mask itself; with one, it hides the selected area. All of this works with a group\'s mask too. Right-click the layer for additional options to reveal all, hide all, apply, or delete the mask.',
        ],
      },
      {
        t: ['Обтравочная маска', 'Clipping mask'], k: 'Ctrl+Alt+G',
        d: [
          'Ограничивает видимость слоя формой слоя, лежащего прямо под ним. Так удобно наложить текстуру, тень или цвет строго внутри букв или вырезанного объекта, не создавая отдельную маску.',
          'Clips a layer so it only appears where the layer directly beneath it has opaque pixels. It\'s an easy way to apply a texture, highlight, or color neatly inside text or a cutout shape.',
        ],
      },
      {
        t: ['Группы', 'Groups'], k: 'Ctrl+G, Ctrl+Shift+G',
        d: [
          'Объединяют связанные слои в одну папку, чтобы вместе их скрывать, передвигать, менять им общую непрозрачность или накладывать одну маску на всех. В режиме наложения «Пропустить» слои внутри группы взаимодействуют с нижними слоями так, будто папки нет. Кнопка с папкой внизу панели «Слои» собирает выбранные слои в новую группу, а если выбран один слой, создаёт пустую.',
          'Organizes related layers into a folder that you can hide, move, mask, or adjust opacity for all at once. With the default Pass Through blend mode, layers inside the group blend with layers below it as if they weren\'t grouped. The folder button at the bottom of the Layers panel puts the selected layers into a new group, or makes an empty one when a single layer is selected.',
        ],
      },
      {
        t: ['Стиль слоя', 'Layer style'],
        d: [
          'Неразрушающие эффекты, которые автоматически подстраиваются под любые изменения на слое: тень и внутренняя тень, внешнее и внутреннее свечение, глянец, обводка цветом или градиентом, тиснение, наложение цвета и градиента, а также параметры наложения. «Непрозрачность заливки» в параметрах наложения делает прозрачными только пиксели самого слоя, а его эффекты оставляет как есть: например, текст с заливкой 0 % и обводкой превращается в контурные буквы. Обводок, теней и наложений может быть по нескольку: кнопка «+» в строке эффекта добавляет ещё один такой же. Тени, свечения и обводки смешиваются с нижними слоями в своём режиме наложения. В градиенте может быть сколько угодно цветов, а участки — полупрозрачными: щелчок под полосой градиента добавляет точку цвета, над ней — точку непрозрачности.\n\nКлик по значку fx в строке слоя сворачивает и разворачивает список эффектов под ним, а двойной клик открывает окно их настройки. «Глаз» эффекта в этом списке скрывает его, а «глаз» в строке «Эффекты» — все эффекты слоя разом; при повторном клике возвращаются те, что были видны, с прежними настройками. Крестик, который появляется в конце строки эффекта при наведении, удаляет этот эффект. Стрелка после надписи «Эффекты» сворачивает список эффектов, а сама строка «Эффекты» остаётся на месте.\n\nЧтобы дать другим слоям такой же стиль, щёлкните правой кнопкой по слою со стилем и выберите «Скопировать стиль слоя», затем выделите нужные слои (можно и в другой вкладке) и выберите «Вставить стиль слоя». Их эффекты и непрозрачность заливки заменятся целиком, а режим наложения и непрозрачность самих слоёв останутся прежними.',
          'Live effects that automatically adapt whenever you edit the layer: drop shadow and inner shadow, outer and inner glow, satin, stroke in a color or a gradient, bevel and emboss, color overlay, gradient overlay, and blending options. Fill Opacity in the blending options fades only the layer\'s own pixels and leaves its effects as they are: text with a 0% fill and a stroke, for example, becomes outlined letters. Strokes, shadows and overlays can be added several times: the + on an effect\'s row adds another one like it. Shadows, glows and strokes blend with the layers below in their own blend modes. A gradient can have any number of colors and fade to transparent: click below its strip to add a color stop, above it to add an opacity stop.\n\nClick the fx badge on a layer to fold or unfold the list of its effects, or double-click to edit them. The eye of an effect in that list hides it, and the eye of the Effects row hides all the layer\'s effects at once; click it again to bring back the ones that were visible, with their settings. The cross that appears at the end of an effect\'s row when you point at it deletes that effect. The arrow after the word Effects folds the list of effects, and the Effects row itself stays.\n\nTo give other layers the same style, right-click a layer that has one and choose Copy Layer Style, then select the layers (in another tab too) and choose Paste Layer Style. Their effects and fill opacity are replaced as a whole, while their own blend mode and opacity stay as they are.',
        ],
      },
      {
        t: ['Свободное трансформирование', 'Free transform'], k: 'Ctrl+T',
        d: [
          'Открывает вокруг слоя рамку трансформации. Потяните за углы, чтобы изменить размер (Shift отключает сохранение пропорций, Alt масштабирует от центра), или за область снаружи рамки, чтобы повернуть слой. Когда включена кнопка «Сохранять пропорции» (цепочка между полями W и H на панели параметров), пропорции сохраняются и при перетаскивании сторон рамки, а ввод W или H меняет и другое поле; с Shift размер меняется свободно. Shift вместе с Alt меняют размер от центра за любой угол или сторону рамки: пропорционально, а при включённой кнопке «Сохранять пропорции» — наоборот, свободно. Если в меню «Просмотр» включена «Привязка», рамка при перемещении и масштабировании прилипает к краям и центрам других слоёв, холста и к направляющим, а также к равным отступам между соседними объектами; прилипает то, что видно, даже если рамка шире (например, у фотографии, обрезанной обтравочной маской). Ctrl, нажатый во время перетаскивания, на время отключает привязку. С Ctrl потяните за угол или сторону, чтобы передвинуть их отдельно. С Ctrl+Shift сторона сдвигается вдоль себя, с Ctrl+Alt противоположный угол или сторона сдвигаются в обратную сторону. Для изменения перспективы тяните угол с Ctrl+Alt+Shift вдоль одной из сторон. Второй угол этой стороны сдвинется навстречу или отдалится. Можно свести углы в одну точку и, продолжая тянуть, поменять их местами.\n\nКнопки «Искажение» и «Изменение перспективы» на панели параметров включают эти режимы без клавиш. Повторное нажатие возвращает обычное изменение размера. Эти режимы и отражение по горизонтали и по вертикали есть и в меню, которое открывается правой кнопкой мыши на холсте. Enter применяет трансформацию, Esc отменяет её.',
          'Places a transform box around the layer. Drag the corners to scale (hold Shift for free proportions, Alt to scale from the center), or drag outside the box to rotate. With Keep proportions on (the chain link between W and H in the options bar), dragging the sides of the box keeps proportions too, and typing W or H changes the other; hold Shift to scale freely. Hold Shift and Alt together to scale from the center by any corner or side: in proportion, or freely when Keep proportions is on. With View → Snap on, the box sticks to the edges and centers of other layers, the canvas, and guides, and to equal gaps between neighboring objects, as you move or scale it; what sticks is what you can see, even when the box is wider (as around a photo cut by a clipping mask). Pressing Ctrl during the drag turns snapping off for the moment. Hold Ctrl and drag a corner or a side to move it on its own. Hold Ctrl+Shift to skew along a side, or Ctrl+Alt to move the opposite corner or side in reverse. For perspective, hold Ctrl+Alt+Shift and drag a corner along either side. The other end of that side moves the opposite way. You can bring the corners together and keep dragging to fold the image over.\n\nThe Distort and Perspective buttons in the options bar turn on these modes without keys. Click the active button again to go back to scaling. These modes and the horizontal and vertical flips are also in the menu that opens with a right-click on the canvas. Press Enter to apply or Esc to cancel.',
        ],
      },
      {
        t: ['Объединение и сведение', 'Merging and flattening'], k: 'Ctrl+E, Ctrl+Shift+E',
        d: [
          '«Объединить с предыдущим» сливает активный слой с тем, что находится под ним, а «Объединить видимые» соединяет все включённые слои в один. Когда выбрано несколько слоёв, вместо «Объединить с предыдущим» в меню стоит «Объединить слои» (тоже Ctrl+E): выбранные слои сливаются в один на месте верхнего из них. Если нужно сохранить исходную структуру, используйте «Свести видимые в новый слой» (Ctrl+Alt+Shift+E) — она создаст объединённую копию поверх остальных. «Выполнить сведение» объединяет весь документ в один фоновый слой.',
          'Merge Down combines the active layer with the one below it, and Merge Visible joins all visible layers into one. With several layers selected, Merge Down becomes Merge Layers (also Ctrl+E): the selected layers are merged into one in place of the topmost. To keep your original layers intact, use Stamp Visible (Ctrl+Alt+Shift+E) to place a flattened copy on top of the stack. Flatten Image collapses the entire document into a single background layer.',
        ],
      },
      {
        t: ['Растрировать', 'Rasterize'],
        d: [
          'Превращает текстовый слой в обычный растровый — это нужно, если вы хотите рисовать по буквам кистью или применять к ним фильтры. После растрирования отредактировать текст как буквы уже нельзя.',
          'Converts a text layer into regular pixels so you can paint on it or run filters. Once rasterized, the text can no longer be edited as live type.',
        ],
      },
    ],
  },
  {
    id: 'adjust', t: ['Коррекция', 'Adjustments'],
    intro: [
      'Все инструменты коррекции находятся в меню «Изображение». Их окна открываются рядом с холстом и сразу показывают результат на активном слое (в пределах выделения, если оно есть). Флажок «До / после» включает разделитель для сравнения с исходником, а удачные настройки можно сохранять как пресеты.\n\nНесколько окон коррекций и фильтров можно держать открытыми одновременно — они выстроятся в живую цепочку и применятся вместе.',
      'All adjustments live in the Image menu. Their windows open beside the canvas and preview changes live on the active layer (or inside an active selection). Toggle Before / After to compare against the original, and save favorite slider combinations as presets.\n\nYou can even keep multiple adjustment and filter windows open at the same time — they stack into a live chain and combine as you tweak them.',
    ],
    items: [
      {
        t: ['Коррекция', 'Adjust'], k: 'Ctrl+U',
        d: [
          'Главное окно для работы со светом и цветом. В блоке «Свет» настраиваются экспозиция, яркость, контраст, светлые участки, тени (помогают вытянуть пересветы и тёмные провалы), а также точки белого и чёрного. Экспозиция меняет количество света, как на фотоаппарате: она задаётся в ступенях (+1 — вдвое больше света), и самые светлые места при этом могут уйти в белый. Яркость же мягко сдвигает средние тона, а чёрное и белое оставляет на месте. В блоке «Цвет» собраны насыщенность, сочность (работает бережнее к уже ярким цветам и оттенкам кожи), температура, оттенок, оттенок кожи и цветовой тон.\n\nНиже находятся «Детали» — резкость, чёткость (локальный контраст) и зернистость — и настройки виньетки: сила, средняя точка, округлость и растушёвка. Кнопка «Авто» быстро подбирает базовые значения, а пресеты переключаются в верхней панели параметров. Блок, который сейчас не нужен, сворачивается щелчком по его заголовку — окно запомнит это до следующего раза.',
          'Your all-in-one window for fixing light and color. Under Light, adjust exposure, brightness, contrast, highlights, and shadows (great for recovering blown-out brights or deep shadows), plus white and black points. Exposure changes the amount of light the way a camera does: it is set in stops (+1 doubles the light), so the brightest areas can blow out to white. Brightness gently shifts the midtones and leaves black and white in place. Under Color, tweak saturation, vibrance (which protects skin tones and already rich colors), temperature, tint, skin tone, and hue.\n\nBelow that, Detail covers sharpness, clarity (local contrast), and grain, while Vignette controls amount, midpoint, roundness, and feather. Click Auto for a quick starting point, or save and apply presets from the options bar. To collapse a block you do not need right now, click its title; the window remembers this next time.',
        ],
      },
      {
        t: ['Уровни', 'Levels'], k: 'Ctrl+L',
        d: [
          'Показывает гистограмму яркости с ползунками чёрного, серого и белого на входе и диапазоном на выходе — для всего RGB или каждого канала по отдельности. Чтобы быстро вернуть блёклому снимку контраст, просто подтяните крайние ползунки к краям гистограммы.',
          'Displays a brightness histogram with black, midtone, and white input sliders plus an output range, for RGB as a whole or individual color channels. Pull the outer sliders inward to the edges of the histogram to quickly restore contrast to a flat photo.',
        ],
      },
      {
        t: ['Кривые', 'Curves'], k: 'Ctrl+M',
        d: [
          'Тонкая настройка яркости и контраста для RGB или каждого канала. Клик по линии добавляет контрольную точку, перетаскивание меняет форму кривой, а чтобы удалить точку, вытяните её за пределы графика или выберите её и нажмите Delete. Классическая S-образная кривая аккуратно усиливает контраст.',
          'Gives you precise tonal control over RGB or individual channels. Click the line to add a control point, drag to shape the curve, and drag a point off the graph (or select it and press Delete) to remove it. A subtle S-curve is a classic way to add punch and contrast.',
        ],
      },
      {
        t: ['HSL-микшер', 'HSL Mixer'],
        d: [
          'Позволяет отдельно менять тон, насыщенность и яркость восьми цветовых диапазонов — от красного до пурпурного. Так можно сделать небо глубже или приглушить кричащую зелень, не затрагивая остальные цвета на снимке.',
          'Adjusts hue, saturation, and luminance independently across eight color ranges, from reds to magentas. Deepen a blue sky or tone down bright greens without shifting the rest of your photo.',
        ],
      },
      {
        t: ['Тонирование', 'Toning'],
        d: [
          'Раздельно окрашивает светлые участки и тени в выбранные оттенки, задавая тон и насыщенность для каждой области. Ползунок «Баланс» смещает границу перехода между ними.',
          'Tints highlights and shadows with separate colors using dedicated hue and saturation sliders. Use Balance to shift where the transition between shadows and highlights sits.',
        ],
      },
      {
        t: ['Быстрые команды', 'Quick commands'], k: 'Ctrl+I, Ctrl+Shift+U',
        d: [
          'Если нужно сработать мгновенно без открытия окна настроек, Ctrl+I сразу инвертирует цвета слоя, а Ctrl+Shift+U обесцвечивает его на 100 %.',
          'When you want an instant result without opening a window, press Ctrl+I to invert the layer\'s colors or Ctrl+Shift+U to desaturate it completely.',
        ],
      },
    ],
  },
  {
    id: 'filters', t: ['Фильтры', 'Filters'],
    intro: [
      'Все фильтры собраны в меню «Фильтры». Они сразу показывают предпросмотр на активном слое (или внутри выделения) и поддерживают сравнение «До / после». Флажок «Сохранять прозрачность» не позволяет размытию и другим эффектам выходить за границы непрозрачных областей.',
      'All filters live in the Filters menu. Each previews live on the active layer (or inside your selection) and includes a Before / After toggle. Check Preserve Transparency to keep blur and effects from bleeding into transparent areas.',
    ],
    items: [
      {
        t: ['Размытие по Гауссу', 'Gaussian Blur'],
        d: [
          'Создаёт мягкое равномерное размытие по всей области. Чем больше радиус, тем сильнее смягчается изображение.',
          'Creates a smooth, even blur across the image. Increase Radius for a stronger softening effect.',
        ],
      },
      {
        t: ['Размытие в движении', 'Motion Blur'],
        d: [
          'Имитирует смаз от быстрого движения в выбранном направлении — достаточно задать угол и расстояние.',
          'Simulates the streak of a fast-moving subject along a set angle and distance.',
        ],
      },
      {
        t: ['Радиальное размытие', 'Radial Blur'],
        d: [
          'Размывает изображение лучами от выбранного центра (эффект наезда) или по кругу (вращение). Положение центра можно смещать по X и Y.',
          'Blurs outward in rays from a focal point (Zoom) or circularly around it (Spin). You can place the center anywhere using the X and Y sliders.',
        ],
      },
      {
        t: ['Размытие по поверхности', 'Surface Blur'],
        d: [
          'Деликатно сглаживает ровные поверхности вроде кожи или неба, но оставляет чёткими контуры. Параметр «Порог» определяет, какие перепады яркости считать границей.',
          'Smooths flat areas like skin or sky while keeping edges sharp. Threshold controls how strong a contrast step needs to be before it is preserved as an edge.',
        ],
      },
      {
        t: ['Размытие поля', 'Field Blur'],
        d: [
          'Позволяет расставить прямо на снимке булавки и задать каждой свою силу размытия. Клик по холсту ставит новую булавку, кольцо вокруг неё меняет размытие, а Delete удаляет выбранную. Ползунок «Блики боке» превращает яркие огни в мягкие световые кружки. Нажмите Enter, чтобы применить результат.',
          'Lets you drop pins directly onto the photo and give each area its own blur strength. Click to add a pin, drag the ring around it to dial in the blur, and press Delete to remove the active pin. Turn up Bokeh Highlights to bloom bright spots into soft circles, then press Enter to apply.',
        ],
      },
      {
        t: ['Размытие диафрагмы', 'Iris Blur'],
        d: [
          'Оставляет резким выбранный эллипс и плавно размывает всё вокруг него. Внешние точки меняют размер эллипса, внутренние — ширину плавного перехода, центральная точка сдвигает область фокуса, а кольцо регулирует силу размытия.',
          'Keeps an elliptical area in focus while softly blurring everything around it. Drag the outer handles to resize the ellipse, the inner handles to shape the transition, the center to reposition it, and the ring to adjust blur strength.',
        ],
      },
      {
        t: ['Наклон-смещение', 'Tilt-Shift'],
        d: [
          'Оставляет резкой одну полосу и размывает кадр выше и ниже неё, создавая эффект миниатюры. Сплошные линии задают зону фокуса, пунктирные — плавный переход, а боковая точка поворачивает полосу.',
          'Keeps a single band sharp while blurring above and below it for a miniature-world look. The solid lines mark the focus zone, the dashed lines set the transition, and the side handle rotates the band.',
        ],
      },
      {
        t: ['Контурная резкость', 'Unsharp Mask'],
        d: [
          'Усиливает микроконтраст вдоль границ, делая снимок чётче. «Эффект» задаёт силу, «Радиус» — ширину усиливаемых контуров, а «Порог» помогает не подчёркивать мелкий шум и текстуру кожи.',
          'Sharpens details by boosting contrast along edges. Amount controls the strength, Radius sets the edge width, and Threshold keeps subtle texture like skin or grain from getting over-sharpened.',
        ],
      },
      {
        t: ['Цветовой контраст', 'High Pass'],
        d: [
          'Выделяет мелкие детали на нейтральном сером фоне. Если применить фильтр к копии слоя и перевести её в режим наложения «Перекрытие» или «Мягкий свет», получится аккуратное повышение резкости.',
          'Isolates fine detail on a neutral gray background. Run it on a duplicate layer and switch its blend mode to Overlay or Soft Light for clean, controlled sharpening.',
        ],
      },
      {
        t: ['Удаление дымки', 'Dehaze'],
        d: [
          'Возвращает контраст и насыщенность фотографиям, снятым в тумане, дымке или через стекло.',
          'Restores contrast and rich color to photos shot through haze, fog, or glass.',
        ],
      },
      {
        t: ['Шумоподавление', 'Reduce Noise'],
        d: [
          'Убирает цифровое зерно, не замыливая важные границы. Яркостный шум и цветные пятна регулируются отдельными ползунками.',
          'Cleans up digital grain while keeping edges intact, with separate sliders for luminance noise and color blotches.',
        ],
      },
      {
        t: ['Добавить шум', 'Add Noise'],
        d: [
          'Накладывает равномерное или гауссово зерно — цветное или монохромное. Пригодится для плёночной фактуры или чтобы сгладить ступеньки в плавных градиентах.',
          'Adds uniform or Gaussian grain in color or monochrome — useful for giving photos a film texture or breaking up banding in smooth gradients.',
        ],
      },
      {
        t: ['Свечение', 'Glow'],
        d: [
          'Добавляет мягкий ореол вокруг самых светлых участков кадра. Можно настроить порог, радиус и силу эффекта, а опция «Тёплое свечение» имитирует плёночную халяцию.',
          'Adds a soft halo around the brightest parts of an image using threshold, radius, and amount controls. Turn on Warm Glow to emulate analog film halation.',
        ],
      },
      {
        t: ['Хроматическая аберрация', 'Chromatic Aberration'],
        d: [
          'Сдвигает цветовые каналы ближе к краям кадра. Положительные значения добавляют художественную кайму как у старых объективов, а отрицательные помогают убрать реальные искажения на фото.',
          'Shifts color channels toward the edges of the frame. Positive values create a stylized vintage-lens fringe, while negative values help correct real lens fringing.',
        ],
      },
      {
        t: ['Тиснение', 'Emboss'],
        d: [
          'Превращает изображение в объёмный рельеф с настраиваемым углом света, высотой и силой эффекта. При желании исходные цвета можно сохранить.',
          'Gives the image a raised, sculpted relief look with adjustable light angle, height, and strength. Check Keep Colors to retain the original palette.',
        ],
      },
      {
        t: ['Выделение краёв', 'Find Edges'],
        d: [
          'Оставляет на слое только контуры объектов, превращая изображение в графичный набросок.',
          'Traces the outlines of shapes and removes flat fills, turning the image into a crisp line drawing.',
        ],
      },
      {
        t: ['Пикселизация', 'Pixelate'],
        d: [
          'Разбивает изображение на крупные цветные квадраты заданного размера — удобно, например, чтобы скрыть лицо или номер автомобиля.',
          'Breaks the image into chunky square blocks of your chosen size — handy for hiding faces, license plates, or creating a retro mosaic effect.',
        ],
      },
      {
        t: ['Полутоновый растр', 'Halftone'],
        d: [
          'Превращает картинку в сетку из точек, как при газетной печати. Можно настроить размер точки, угол сетки и выбрать чёрно-белый или цветной вариант.',
          'Converts the image into a dotted newspaper-print pattern with adjustable dot size, screen angle, and either black-and-white or color dots.',
        ],
      },
      {
        t: ['Обесцвечивание, сепия и инверсия', 'Desaturate, Sepia, and Invert'],
        d: [
          'Быстрые цветовые эффекты: перевод в чёрно-белое, тёплое тонирование под старину или негатив. Ползунок «Эффект» позволяет мягко смешать результат с исходным слоем.',
          'Quick tonal effects for black-and-white, warm vintage sepia, or a color negative. Use the Amount slider to blend the effect gently with the original layer.',
        ],
      },
      {
        t: ['Постеризация и порог', 'Posterize and Threshold'],
        d: [
          '«Постеризация» сокращает количество оттенков до заданного числа уровней яркости, а «Порог» превращает изображение в контрастное чёрно-белое по выбранной границе.',
          'Posterize reduces an image to a specific number of brightness levels for a bold graphic look, while Threshold turns every pixel pure black or white based on a brightness cutoff.',
        ],
      },
      {
        t: ['Карта градиента', 'Gradient Map'],
        d: [
          'Раскрашивает тени и света градиентом из готовых наборов или двух собственных цветов — отличный инструмент для дуотонов и цветовой стилизации.',
          'Maps shadows and highlights onto a color gradient using built-in presets or your own custom colors — ideal for duotones and creative color grading.',
        ],
      },
      {
        t: ['Цветовой LUT (.cube)', 'Color LUT (.cube)'],
        d: [
          'Загружает 3D-таблицу цветокоррекции из файла .cube — так можно применять готовые кинематографические луки и эмуляции плёнки, регулируя их силу ползунком «Эффект».',
          'Applies a 3D color lookup table from a .cube file, letting you use cinema looks and film emulations and dial in their intensity with the Amount slider.',
        ],
      },
    ],
  },
  {
    id: 'image', t: ['Изображение', 'Image'],
    items: [
      {
        t: ['Размер изображения', 'Image Size'], k: 'Ctrl+Alt+I',
        d: [
          'Изменяет размер документа в пикселях, сантиметрах или процентах, с сохранением пропорций или без него. Пиксели и сантиметры переключаются в строке «Единицы», выбор запоминается и действует в обоих окнах размера. Сантиметры — это размер отпечатка по разрешению документа; рядом с ними всегда показано, сколько получится пикселей. В поле «Ресамплинг» выбирается алгоритм пересчёта: режим «Автоматически» сам подбирает оптимальный вариант для уменьшения или увеличения. «Разрешение» в пикселях на дюйм — это плотность для печати: она сохраняется в файле и задаёт размер отпечатка. Если размер показан в пикселях, при её изменении они не пересчитываются. Если в сантиметрах, сохраняется размер отпечатка, а пиксели пересчитываются: например, 15 × 10 см при 300 пикселях на дюйм — это 1772 × 1181 пиксель.',
          'Resizes the entire document in pixels, centimeters, or percent, with or without locked proportions. Units switches between pixels and centimeters; the choice is remembered and applies to both size windows. Centimeters are the printed size at the document\'s resolution, and the pixels they come to are always shown next to them. Under Resample, choose how pixels are recalculated — Automatic picks the best method depending on whether you\'re shrinking or enlarging. Resolution, in pixels per inch, is the print density: it is saved with the file and sets the printed size. With the size shown in pixels, changing it leaves the pixels as they are. With the size in centimeters, the printed size stays and the pixels change to match: 15 × 10 cm at 300 pixels per inch, for example, is 1772 × 1181 pixels.',
        ],
      },
      {
        t: ['Размер холста', 'Canvas Size'], k: 'Ctrl+Alt+C',
        d: [
          'Добавляет поля вокруг изображения или обрезает его без масштабирования самих пикселей. Ширина и высота задаются в пикселях или сантиметрах (строка «Единицы»; сантиметры считаются по разрешению документа), а «Масштаб» меняет обе стороны сразу, в процентах от текущего размера. Чтобы прибавить к стороне несколько пикселей, впишите в поле сумму, например «1072+200». С галочкой «Сохранять пропорции» вторая сторона меняется вместе с первой. «Расположение» задаёт, от какого края расширять холст, а «Цвет расширения» выбирает заливку новых полей: прозрачность, фоновый, белый или чёрный цвет.',
          'Adds space around the image or trims the edges without scaling your pixels. Set the width and height in pixels or centimeters (choose under Units; centimeters go by the document\'s resolution), or use Scale to change both sides at once by a percentage of the current size. To add a few pixels to a side, type a sum into its field, such as 1072+200. With Constrain proportions on, the other side follows. Use Anchor to choose which direction the canvas grows, and pick transparent, background, white, or black for the new border.',
        ],
      },
      {
        t: ['Вращение изображения', 'Image Rotation'],
        d: [
          'Поворачивает весь документ на 180°, 90° или на произвольный угол, а также отражает холст по горизонтали или вертикали. Чтобы повернуть только один слой, воспользуйтесь кнопками в параметрах инструмента «Перемещение».',
          'Rotates the entire document by 180°, 90°, or any custom angle, and flips the canvas horizontally or vertically. To rotate a single layer instead, use the buttons in the Move tool\'s options bar.',
        ],
      },
      {
        t: ['Кадрировать по выделению', 'Crop to Selection'],
        d: [
          'Обрезает весь документ ровно по границам текущего выделения.',
          'Trims the entire document tightly to the bounds of your active selection.',
        ],
      },
      {
        t: ['Внешний канал', 'Apply Image'],
        d: [
          'Накладывает на активный слой другой слой, объединённое изображение или отдельный канал (R, G, B либо прозрачность) из этого или другого открытого документа того же размера. Можно выбрать режим наложения и непрозрачность, а для «Сложения» и «Вычитания» — дополнительно задать масштаб и сдвиг.',
          'Blends another layer, the merged composite, or an individual channel (R, G, B, or transparency) from the current document or another open one of the same size onto the active layer. Choose any blend mode and opacity, plus scale and offset when using Add or Subtract.',
        ],
      },
      {
        t: ['Цветовой профиль', 'Color Profile'],
        d: [
          'Показывает текущий профиль документа и позволяет сменить его (название профиля всегда видно и в строке состояния, рядом с размерами документа). «Преобразовать» переводит цвета в sRGB, Display P3 или Adobe RGB, сохраняя внешний вид картинки, а «Назначить» начинает трактовать те же значения пикселей в другом пространстве, из-за чего цветопередача меняется.\n\nЗдесь же можно перевести изображение в «Индексированные цвета» — свести его к палитре до 256 оттенков с опциональным дизерингом.',
          'Shows the document\'s active color profile and lets you change it (the profile\'s name is also always visible in the status bar, next to the document size). Convert translates colors into sRGB, Display P3, or Adobe RGB while keeping the image looking the same, whereas Assign reinterprets the existing pixel numbers in another color space, changing how the image looks.\n\nThis window also includes Indexed Colors, which reduces the image to a palette of up to 256 colors with optional dithering.',
        ],
      },
      {
        t: ['Показать метаданные', 'Show Metadata'],
        d: [
          'Открывает плавающее окно с информацией о файле и параметрами съёмки EXIF: моделью камеры и объектива, выдержкой, диафрагмой, ISO, датой и координатами GPS.',
          'Opens a floating panel with file details and EXIF shooting data — camera and lens model, exposure settings, focal length, date taken, and GPS coordinates.',
        ],
      },
    ],
  },
  {
    id: 'ai', t: ['ИИ-функции', 'AI features'],
    intro: [
      'Увеличение разрешения, повышение качества, удаление фона, выделение объекта и заливка с учётом содержимого работают локально на вашем компьютере без ключей и интернета — каждая модель скачивается один раз, с вашего согласия, при первом запуске и хранится в кэше (посмотреть занятое место и очистить кэш можно в «Редактирование → Настройки», в группе «ИИ»). Модель, которой не пользуются несколько минут, выгружается из памяти и при следующем запуске команды загружается из кэша снова.\n\nОблачные сервисы Stability AI и Topaz Labs подключаются по желанию через ваши собственные API-ключи и списывают кредиты аккаунта. Ключи хранятся только на вашем компьютере (в экспорт настроек они попадают лишь по вашему выбору и зашифрованными паролем), а изображение отправляется в сервис исключительно по вашей команде.',
      'Upscaling, quality enhancement, background removal, subject selection, and content-aware fill run locally on your computer without keys or internet access — each model is downloaded once, after you agree, on first use and cached (view or clear cached models in Edit → Settings, under AI). A model that hasn\'t been used for a few minutes is unloaded from memory and loaded from the cache again the next time a command needs it.\n\nCloud services (Stability AI and Topaz Labs) are optional and run on your own API keys. Your keys never leave your computer (a settings export includes them only if you choose to, encrypted with a password), and images are only sent when you explicitly start a cloud operation.',
    ],
    items: [
      {
        t: ['Увеличить разрешение (ИИ)', 'Upscale (AI)'],
        d: [
          'Увеличивает изображение в 2x или 4x, бережно восстанавливая мелкие детали. Доступны две локальные модели без интернета: быстрая Real-ESRGAN (5 МБ) и RealPLKSR (28 МБ, с отдельными весами для 2x и 4x — бережно сохраняет естественную текстуру на фотографиях). Обе увеличивают растровые слои по отдельности и сохраняют редактируемость текста.\n\nДля облачного увеличения можно выбрать Topaz Labs или Stability AI. Topaz сам подбирает подходящую модель под снимок: деликатную High Fidelity для уже резких фотографий, Standard для мягких и Low Resolution для небольших изображений. Stability AI принимает картинки размером до 1536 px по длинной стороне и до 1 Мп.',
          'Enlarges an image by 2x or 4x while reconstructing fine detail. Two local offline models are available: fast Real-ESRGAN (5 MB) and RealPLKSR (28 MB, with separate 2x and 4x models that preserve natural photo texture). Both upscale raster layers individually and keep text editable.\n\nFor cloud upscaling, choose Topaz Labs or Stability AI. PhotoPane automatically selects the right Topaz model for your photo — High Fidelity for sharp shots, Standard for softer ones, and Low Resolution for small images. Stability AI accepts images up to 1536 px per side and 1 MP.',
        ],
      },
      {
        t: ['Повысить качество (ИИ)', 'Enhance Quality (AI)'],
        d: [
          'Убирает шум и следы сжатия и делает детали чётче, не меняя размера изображения: текущий слой увеличивается выбранным способом и уменьшается обратно. Результат попадает в тот же слой, новый не создаётся — если нужен исходник, сначала сделайте копию слоя.\n\nВ окне те же способы, что и при увеличении разрешения: локальные Real-ESRGAN и RealPLKSR или облачные Topaz Labs и Stability AI (их цена и остаток на счёте видны до запуска). Прозрачность и маска слоя не меняются; если есть выделение, изменится только оно, а в облачный сервис отправится только выделенная часть. Выбранный способ запоминается отдельно от увеличения разрешения.',
          'Removes noise and compression marks and firms up detail without changing the image size: the current layer is upscaled with the chosen engine and scaled back. The result goes into the same layer and no new layer is made — if you need the original, duplicate the layer first.\n\nThe window offers the same engines as Upscale: local Real-ESRGAN and RealPLKSR, or cloud Topaz Labs and Stability AI (their price and your balance are shown before anything starts). The layer\'s transparency and mask stay as they are; with a selection, only the selected area changes, and only that area is sent to a cloud service. The engine you choose is remembered separately from Upscale.',
        ],
      },
      {
        t: ['Удалить фон (ИИ)', 'Remove Background (AI)'],
        d: [
          'Определяет главный объект на слое и прячет фон с помощью маски слоя. Исходные пиксели при этом не удаляются, поэтому края всегда можно аккуратно подправить кистью по маске.\n\nВ окне можно выбрать локальную BiRefNet Lite (118 МБ — точнее выделяет волосы и мелкие детали, оптимальна с WebGPU), локальную IS-Net (84 МБ — легче и быстрее, особенно на процессоре) или облачный Stability AI. Последний выбор запоминается.',
          'Detects the main subject on the active layer and hides the background using a layer mask. Because no pixels are erased, you can always refine the edges afterward with a brush on the mask.\n\nChoose local BiRefNet Lite (118 MB — more accurate on hair and fine edges, best with WebGPU), local IS-Net (84 MB — lighter and faster, especially on CPU), or cloud Stability AI. Your last choice is remembered.',
        ],
      },
      {
        t: ['Выделить объект (ИИ)', 'Select Subject (AI)'],
        d: [
          'Находит главный объект на снимке и сразу создаёт вокруг него выделение. Использует те же локальные модели (BiRefNet Lite или IS-Net) либо облачный Stability AI.\n\nЕсли на снимке уже есть выделение, объект ищется только внутри него, а в облачный сервис отправляется только выделенная часть. Ту же команду можно вызвать правым кликом по выделению: «Выделить объект в этой области».',
          'Finds the main subject in the image and turns it into an active selection. Uses the same local models (BiRefNet Lite or IS-Net) or cloud Stability AI.\n\nWith a selection on the canvas, only the selected area is searched, and only that part is sent to a cloud service. You can also right-click the selection and choose Select Subject in This Area.',
        ],
      },
      {
        t: ['Заливка с учётом содержимого', 'Content-Aware Fill'], k: 'Shift+F5',
        d: [
          'В окне «Выполнить заливку» и при расширении холста кадрированием режим «С учётом содержимого» работает одним из трёх способов. Классический алгоритм достраивает область кусочками окружающего изображения и сохраняет его резкость. MI-GAN (28 МБ) — быстрая локальная нейросеть, хорошо убирает небольшие предметы. LaMa (198 МБ, тоже локальная) точнее продолжает линии и крупные формы, но работает медленнее.\n\nНейросети видят область в квадрате 512 × 512 пикселей, поэтому большая область у них получается мягче окружающего снимка. Выбранный способ запоминается и общий для заливки и кадрирования.',
          'In the Fill dialog and when extending the canvas with the Crop tool, Content-Aware works in one of three ways. The classic algorithm rebuilds the area from pieces of the surrounding image and keeps it sharp. MI-GAN (28 MB) is a fast local neural network, good at removing small objects. LaMa (198 MB, also local) carries on lines and large shapes more faithfully, but runs slower.\n\nThe neural networks see the area in a 512 × 512 pixel square, so a large area comes out softer than the photo around it. Your choice is remembered and shared between Fill and Crop.',
        ],
      },
      {
        t: ['Дорисовка при кадрировании', 'AI fill when cropping'],
        d: [
          'Вытяните рамку кадрирования за края снимка и выберите в списке «Расширение» вариант «Дорисовать через ИИ» — недостающие участки сгенерируются на отдельном слое поверх изображения. Чтобы сервис принял запрос, часть снимка внутри рамки не должна быть длиннее соотношения 2,5 : 1. Если нет ключа или интернета, выберите вариант «С учётом содержимого» — он работает локально.',
          'Drag the crop frame beyond the canvas edges and set Extend to Fill in with AI to generate the missing areas on a new layer above your image. The portion of the photo inside the frame must have an aspect ratio of 2.5 : 1 or less. If you\'re offline or don\'t have an API key, choose Content-Aware to fill the space locally instead.',
        ],
      },
      {
        t: ['Кредиты: остаток и расход', 'Credits: balance and spending'],
        d: [
          'В настройках, в группе «ИИ», под каждым ключом показывается текущий остаток на аккаунте — заодно это сразу проверяет, что ключ рабочий. Ниже ведётся локальный учёт того, сколько кредитов и запросов потратил сам PhotoPane за 7 дней, 30 дней или всё время; траты других программ с тем же ключом сюда не попадают.\n\nСтоимость видна прямо там, где вы запускаете операцию: в окнах увеличения разрешения, удаления фона, выделения объекта и пакетной обработки, а перед дорисовкой при кадрировании PhotoPane показывает окно подтверждения с названием сервиса, ценой и остатком. После каждого облачного запроса появляется уведомление о том, сколько кредитов списано и сколько осталось.\n\nКогда выбрано несколько слоёв, «Повысить качество», «Удалить фон» и «Выделить объект» обрабатывают их отдельными запросами, а окно говорит, сколько слоёв отправится в сервис. Слои, которых не видно на холсте, в облако не отправляются. Видимый слой «Повысить качество» и «Удалить фон» отправляют целиком, вместе с тем, что скрыто маской или вышло за край холста: если такие части есть, окно об этом предупредит. Если часть слоёв обработать не удалось, готовые результаты применяются сразу, а окно предлагает повторить для остальных: второй раз платить за готовые не придётся.',
          'In Settings, under AI, each API key displays your current account balance — which also confirms the key is valid. Below that, PhotoPane tracks how many credits and requests the app itself has used over the last 7 days, 30 days, or all time, counted locally without mixing in activity from other apps.\n\nYou always see the price before running an operation: right inside the Upscale, Remove Background, Select Subject, and Batch Processing dialogs, and in a confirmation prompt before generative crop fill — showing which service receives the image, the cost, and your balance. Once a cloud request finishes, a toast shows how many credits were spent and how many remain.\n\nWith several layers selected, Enhance Quality, Remove Background, and Select Subject process them in separate requests, and the window says how many layers will be sent to the service. Layers that aren\'t visible on the canvas are not sent to the cloud. Enhance Quality and Remove Background send a visible layer whole, including what a mask hides or what lies beyond the canvas edges; if there are such parts, the window says so. If some of the layers fail, the finished results are applied right away and the window offers to try again with the rest, so you don\'t pay twice for the finished ones.',
        ],
      },
    ],
  },
  {
    id: 'file', t: ['Файл и пакетная обработка', 'File and batch processing'],
    items: [
      {
        t: ['Поместить', 'Place'],
        d: [
          'Добавляет изображение из файла новым слоем в открытый документ. Тот же результат даёт перетаскивание файлов на холст — каждый станет отдельным слоем; файлы, перетащенные на панель вкладок, откроются как новые документы.',
          'Imports an image file as a new layer in your open document. You can also drag files onto the canvas to add each one as its own layer; files dropped on the tab bar open as new documents instead.',
        ],
      },
      {
        t: ['Пакетная обработка', 'Batch processing'],
        d: [
          'Обрабатывает сразу целую папку или набор файлов, шаг за шагом: повышает качество или увеличивает разрешение и удаляет фон с помощью ИИ, приводит длинную сторону к заданному размеру (изображения меньше него по желанию увеличиваются), применяет автокоррекцию или сохранённый пресет и сохраняет в JPEG, PNG или WebP, при необходимости с метаданными EXIF.\n\nЛокальные модели скачиваются один раз, до первого файла, а облачные сервисы списывают кредиты за каждый файл — стоимость видна в окне. Удалённый фон остаётся прозрачным в PNG и WebP, а в JPEG становится белым. Готовые файлы складываются в отдельную папку или заменяют оригиналы; если какие-то файлы обработать не удалось, в конце появится их список.',
          'Processes a whole folder or group of files in one go, step by step: enhance quality or upscale, and remove the background with AI, resize so the long side matches a set size (smaller images can be enlarged too), run Auto adjustment or apply a saved preset, and save as JPEG, PNG, or WebP, optionally keeping EXIF metadata.\n\nLocal models are downloaded once, before the first file; cloud services charge credits for every file, and the window shows the cost. A removed background stays transparent in PNG and WebP and turns white in JPEG. Results go into a separate folder or overwrite the originals; files that couldn\'t be processed are listed at the end.',
        ],
      },
      {
        t: ['Печать', 'Print'], k: 'Ctrl+P',
        d: [
          'Отправляет текущий документ на печать через стандартный системный диалог. Изображение печатается в размере по своему разрешению (Изображение → Размер изображения), а если не помещается на лист, уменьшается.',
          'Sends the active document to your printer using the system print dialog. The picture prints at the size its resolution gives (Image → Image Size), made smaller if it doesn\'t fit the paper.',
        ],
      },
      {
        t: ['Открывать файлы PSD в PhotoPane', 'Open PSD files in PhotoPane'],
        d: [
          'Кнопка в настройках десктопной версии для Windows («Редактирование → Настройки», группа «Основные») — регистрирует PhotoPane как программу по умолчанию для файлов .psd.',
          'A button in the settings of the Windows desktop app (Edit → Settings, General) — registers PhotoPane as your default editor for .psd files.',
        ],
      },
    ],
  },
];
