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
      'Наверху окна находится главное меню, под ним — параметры выбранного инструмента и вкладки открытых документов. Слева собраны инструменты, справа расположены панели «Навигатор», «История» и «Слои».\n\nВнизу идёт строка состояния. Она показывает масштаб, размер и цветовой профиль документа, а ещё подсказывает, что делать выбранным инструментом и какие клавиши ему помогают.',
      'The menu bar is at the top of the window, with the options of the selected tool and the tabs of open documents below it. The tools are on the left, and the Navigator, History, and Layers panels are on the right.\n\nThe status bar runs along the bottom. It shows the zoom, the size, and the color profile of the document, and tells you what to do with the selected tool and which keys help.',
    ],
    items: [
      {
        t: ['Открыть и создать', 'Open and create'], k: 'Ctrl+O, Ctrl+N',
        d: [
          'Чтобы открыть изображение, выберите «Файл → Открыть» или перетащите файл на панель вкладок. Пока ничего не открыто, файл можно отпустить в любом месте окна. PhotoPane открывает PNG, JPEG, WebP, GIF, BMP, AVIF и PSD со слоями, масками и текстом, который можно править. Файл, который уже открыт, второй раз не откроется: PhotoPane покажет его вкладку (браузер не всегда сообщает, что это тот же файл). Если с тех пор файл изменила другая программа, во вкладке откроется его новая версия, а когда в ней есть несохранённые изменения, PhotoPane сначала спросит.\n\n«Файл → Создать» открывает чистый документ, размер и фон которого вы выбираете сами. Скопированное изображение превращает в документ команда «Создать из буфера обмена». Если нужен только его размер, выберите в окне нового документа набор «Буфер обмена».\n\nCtrl+V вставляет скопированное изображение в открытый документ новым слоем, а если документа нет, создаёт его.\n\nФайлы, с которыми вы недавно работали, собраны в «Файл → Недавние файлы». Браузер может заново спросить разрешение на доступ к файлу, а в Safari и Firefox этого списка нет.',
          'To open an image, choose File → Open or drag a file onto the tab bar. While nothing is open, you can drop it anywhere in the window. PhotoPane opens PNG, JPEG, WebP, GIF, BMP, AVIF, and PSD files with layers, masks, and editable text. A file that is already open isn\'t opened again: PhotoPane shows its tab (a browser can\'t always tell that it is the same file). If another program has changed the file since, its new version opens in that tab, and PhotoPane asks first when the tab has unsaved changes.\n\nFile → New starts a blank document of the size and background you choose. New from Clipboard turns a copied image into a document. If you only need its size, pick the Clipboard preset in the New Document window.\n\nCtrl+V pastes a copied image into the open document as a new layer, or makes a document of it when none is open.\n\nFiles you worked on recently are in File → Open Recent. A browser may ask for access to the file again, and in Safari and Firefox there is no such list.',
        ],
      },
      {
        t: ['Вкладки', 'Tabs'],
        d: [
          'Каждый открытый документ показан на своей вкладке. После имени видны расширение файла, в который пишет «Сохранить», и масштаб, а точка между ними означает, что есть несохранённые изменения. Вкладки можно менять местами, перетаскивая их вдоль панели. «+» после них открывает начальный экран, и документ, который вы затем откроете или создадите, появится на его месте.\n\nКликните по вкладке правой кнопкой мыши, чтобы закрыть её, закрыть все остальные или сделать дубликат документа. Дубликат откроется рядом, без файла и с собственной историей.\n\nВ программе для компьютера в этом меню можно ещё показать файл в папке (в Windows пункт называется «Открыть в проводнике», на Mac — «Показать в Finder», в Linux — «Показать в папке») и скопировать путь к нему. Для этого документ должен быть открыт из файла или сохранён в файл.',
          'Each open document has a tab of its own. After the name come the extension of the file that Save writes to and the zoom, and a dot between them means there are unsaved changes. Drag a tab along the bar to change the order. The + after the tabs opens the start screen, and the document you open or create next takes its place.\n\nRight-click a tab to close it, close all the others, or duplicate the document. The duplicate opens in the next tab, with no file and a history of its own.\n\nIn the desktop app, the same menu can also show the file in its folder (Show in Explorer on Windows, Reveal in Finder on a Mac, Show in Folder on Linux) and copy its path. For that, the document has to be opened from a file or saved to one.',
        ],
      },
      {
        t: ['Сохранить и экспортировать', 'Save and export'], k: 'Ctrl+S, Ctrl+Shift+S',
        d: [
          '«Сохранить» записывает изменения в тот же файл и в том же формате. «Сохранить как» каждый раз спрашивает, куда записать файл. В Safari и Firefox браузер не даёт записывать в файл, поэтому там каждый раз открывается окно «Сохранить как», а файл попадает в загрузки. Если перетащить файл в окно браузера, PhotoPane не узнает, где он лежит, и при первом сохранении спросит, куда его записать. GIF, BMP и AVIF программа только читает, поэтому для них предложит другой формат. Пока работа не закончена, храните её в PSD: в нём останутся слои, маски, стили, направляющие и текст, который можно править.\n\nДокумент, открытый из PSD или хотя бы раз сохранённый в PSD, «Сохранить» записывает в этот PSD. Если в нём есть то, что PhotoPane не сохранит, например корректирующие слои, программа сначала предложит сохранить копию. «Сохранить как» в JPEG, PNG, WebP или PDF создаёт отдельный файл, а точка на вкладке остаётся, пока изменения не попали в PSD. Чтобы перейти на другой PSD, сохраните документ в PSD под новым именем.\n\n«Экспортировать как» сводит слои и записывает копию в JPEG, PNG, WebP или PDF. В окне можно изменить размер и качество и сразу увидеть, сколько займёт файл. Качество запоминается для каждого формата отдельно.\n\nДата съёмки, камера и место хранятся в JPEG и PSD. В PSD и в JPEG, сохранённом поверх своего файла, они остаются всегда, а в новый JPEG попадают, если отметить «Сохранить метаданные».',
          'Save writes your changes to the same file in the same format. Save As asks where to save the file every time. Safari and Firefox don\'t allow writing to a file, so the Save As window opens there every time, and the file goes to your downloads. If you drag a file into a browser window, PhotoPane can\'t tell where it is stored and asks where to save it the first time. PhotoPane can only read GIF, BMP, and AVIF, so for these it offers another format. While a piece of work isn\'t finished, keep it as PSD: layers, masks, styles, guides, and editable text all stay in it.\n\nIf a document was opened from a PSD, or saved as one at least once, Save writes to that PSD. If the PSD has something PhotoPane can\'t save, such as adjustment layers, you are first offered to save a copy. Save As to JPEG, PNG, WebP, or PDF makes a separate file, and the dot on the tab stays until your changes are in the PSD. To switch to another PSD, save the document as PSD under a new name.\n\nExport As merges the layers and writes a copy as JPEG, PNG, WebP, or PDF. You can change the size and quality in its window and see right away how large the file will be. The quality is remembered for each format separately.\n\nThe date, camera, and location are stored in JPEG and PSD files. A PSD, and a JPEG saved over its own file, always keep them; a new JPEG gets them if you tick Keep metadata.',
        ],
      },
      {
        t: ['Масштаб и перемещение', 'Zoom and navigation'], k: 'Ctrl+0, Ctrl+1, Space',
        d: [
          'Чтобы приблизить или отдалить место под курсором, крутите колесо мыши с зажатым Ctrl или Alt. Ctrl+= и Ctrl+− меняют масштаб по шагам, Ctrl+0 показывает документ целиком, а Ctrl+1 — в масштабе 100 %.\n\nЧтобы сдвинуть изображение, зажмите пробел и тяните мышью: любой инструмент на это время станет «Рукой». На крупных снимках помогает панель «Навигатор». В ней можно передвинуть рамку видимой области или изменить масштаб ползунком. Двойной клик по ползунку возвращает масштаб, с которым изображение открылось: большое вписано в окно, небольшое показано в 100 %.\n\nЧтобы менять масштаб одним колесом, без клавиш, включите в настройках «Масштабирование колёсиком мыши».',
          'To zoom in or out at the pointer, hold Ctrl or Alt and turn the mouse wheel. Ctrl+= and Ctrl+− zoom in steps, Ctrl+0 shows the whole document, and Ctrl+1 shows it at 100%.\n\nTo move the image, hold Space and drag: any tool becomes the Hand while the key is down. On large photos, the Navigator panel helps. Drag the frame in it to choose what you see, or zoom with its slider. Double-click the slider to go back to the zoom the image opened with: a large one fitted to the window, a small one at 100%.\n\nTo zoom with the wheel alone, with no key held, turn on Zoom with scroll wheel in Settings.',
        ],
      },
      {
        t: ['История', 'History'], k: 'Ctrl+Z, Ctrl+Shift+Z',
        d: [
          'Каждое изменение становится шагом в панели «История». Ctrl+Z отменяет последний шаг, Ctrl+Shift+Z возвращает его, а клик по любому шагу в списке переносит документ прямо к нему. Если вернуться назад и сделать новую правку, шаги после этого места исчезнут.\n\nХранится до 100 последних шагов. Другое число можно задать в настройках.',
          'Every change becomes a step in the History panel. Ctrl+Z undoes the last step, Ctrl+Shift+Z brings it back, and a click on any step in the list takes the document straight to it. If you go back and make a new change, the steps after that point are gone.\n\nHistory keeps up to 100 steps. You can set another number in Settings.',
        ],
      },
      {
        t: ['Сравнение (Просмотр → Дублировать и сравнить)', 'Compare (View → Duplicate and Compare)'],
        d: [
          'Помогает сравнить две версии одного изображения. Окно делится на две половины, и справа открывается копия документа вместе с его историей. Одну половину можно вернуть на несколько шагов назад или обработать иначе.\n\nМасштаб и положение у половин общие. Даже если одну из копий увеличить в 2 или 4 раза, на экране обе останутся одного размера. Чтобы закончить сравнение, выберите этот пункт меню ещё раз: обе версии останутся на своих вкладках.',
          'Helps you compare two versions of an image. The window splits in two, and a copy of the document opens on the right, history included. Take one side a few steps back, or edit it differently.\n\nBoth sides share the zoom and position. Even if you upscale one of the copies 2 or 4 times, they stay the same size on screen. To finish, choose the command again: both versions stay open in their tabs.',
        ],
      },
      {
        t: ['Линейки и направляющие', 'Rulers and guides'], k: 'Ctrl+R, Ctrl+;',
        d: [
          'Направляющие — это тонкие линии поверх изображения, по которым выравнивают слои и текст. Ctrl+R показывает линейки по краям холста: потяните с линейки, и появится направляющая. Если нужен точный отступ или другой цвет, выберите «Просмотр → Создать направляющую».\n\nИнструментом «Перемещение» направляющую можно передвинуть, а если утащить её за край изображения, она удалится. Ctrl+; прячет все направляющие и показывает их снова. Действия с ними записываются в «Историю», а сами они вместе с цветом сохраняются в PSD.\n\nПока вы тянете направляющую, рядом с курсором виден её отступ. Она прилипает к краям и серединам холста и объектов и к середине промежутка между ними. Ещё она находит равный шаг между другими направляющими и одинаковые отступы от краёв холста. Например, вертикальную направляющую можно поставить на том же расстоянии от края, что и горизонтальную.',
          'Guides are thin lines over the image that help you line up layers and text. Ctrl+R shows rulers along the edges of the canvas: drag from a ruler, and a guide appears. If you need an exact position or another color, choose View → Create Guide.\n\nMove a guide with the Move tool, or drag it off the image to delete it. Ctrl+; hides all guides and shows them again. Changes to guides are recorded in History, and the guides are saved in the PSD together with their colors.\n\nWhile you drag a guide, its offset is shown beside the pointer. It sticks to the edges and middles of the canvas and of objects, and to the middle of the gap between them. It also finds equal steps between other guides and equal margins at the canvas edges. For example, a vertical guide can go at the same distance from the edge as a horizontal one.',
        ],
      },
      {
        t: ['Привязка', 'Snapping'], k: 'Ctrl+Shift+;',
        d: [
          'Привязка помогает ставить всё ровно. Пока вы что-то двигаете или рисуете, края и середина прилипают к холсту, направляющим и другим объектам, а розовые линии показывают, с чем они совпали. Это работает для слоёв, выделенного фрагмента, контура выделения, рамки свободного трансформирования, а ещё для новых фигур, выделений и текстовых блоков.\n\nПривязка находит и равные промежутки. Когда расстояние до соседа становится таким же, как между другими объектами, или объект встаёт ровно посередине, появляются розовые отрезки с числом пикселей. Так собирают коллаж с одинаковыми отступами между снимками.\n\nУчитывается только то, что видно: у снимка под маской — его открытая часть, без тени, обводки и других стилей. Если двигать снимок внутри обтравочной маски, он прилипнет к её краям, а не к другим снимкам.\n\nЧтобы отключить привязку на время, зажмите Ctrl, когда уже начали тянуть. Совсем её выключает «Просмотр → Привязка» или Ctrl+Shift+;.',
          'Snapping helps you line things up. While you move or draw something, its edges and middle stick to the canvas, to guides, and to other objects, and pink lines show what they match. This works for layers, a selected piece of a layer, a selection outline, the Free Transform box, and for new shapes, selections, and text boxes.\n\nSnapping finds equal gaps too. When the distance to a neighbor becomes the same as between other objects, or an object lands exactly halfway, pink segments appear with the width in pixels. This is how you build a collage with even spacing between photos.\n\nOnly what you can see counts: for a photo under a mask, its visible part, without the shadow, stroke, and other styles. A photo moved inside its clipping mask sticks to the edges of the mask, not to other photos.\n\nTo turn snapping off for a moment, hold Ctrl once you have started dragging. To turn it off altogether, use View → Snap or Ctrl+Shift+;.',
        ],
      },
      {
        t: ['Основной и фоновый цвет', 'Foreground and background color'], k: 'X, D',
        d: [
          'Два квадрата внизу панели инструментов показывают основной и фоновый цвета. Кликните по любому, чтобы выбрать другой. Клавиша X меняет цвета местами, а D возвращает чёрный и белый.\n\nОсновным цветом рисуют «Кисть» и «Заливка», им набирается текст и заливаются фигуры. Фоновым обводятся фигуры, им же можно заполнить новое место при расширении холста. Ластик рисует фоновым цветом на слое, где закреплены прозрачные пиксели.\n\nЦвета в параметрах «Текста» и «Фигуры» — это те же два цвета: выбранный там появится и в квадрате.',
          'The two squares at the bottom of the toolbar show the foreground and background colors. Click either one to choose another. X swaps the colors, and D brings back black and white.\n\nThe Brush and the Paint Bucket paint with the foreground color, and text and the fill of shapes take it too. Shapes are stroked with the background color, and it can fill the new space when you extend the canvas. The Eraser paints with it on a layer whose transparent pixels are locked.\n\nThe colors in the Type and Shape options are the same two: one you pick there shows up in its square as well.',
        ],
      },
      {
        t: ['Окна и панели', 'Windows and panels'],
        d: [
          'Окна коррекций и фильтров открываются рядом с изображением и сразу показывают на нём результат. Окно можно перетащить, и PhotoPane запомнит его место. Панель справа сворачивается кликом по заголовку, а ширина всей колонки меняется, если потянуть её за край.\n\nВ числовых полях можно считать: введите «1920*2» или «300+50», и после Enter в поле окажется результат. В большинстве полей стрелки вверх и вниз меняют число на один шаг, а с Shift — сразу на десять.\n\nЕсли окна и панели перепутались, выберите «Просмотр → Сбросить расположение окон и панелей», и всё вернётся на свои места.',
          'Adjustment and filter windows open beside the image and show the result on it at once. Drag a window wherever you like, and PhotoPane remembers the place. Click the title of a panel on the right to fold it, and drag the edge of the column to change its width.\n\nYou can do sums in number fields: type 1920*2 or 300+50, and the result appears when you press Enter. In most fields, the up and down arrow keys change the number by one step, or by ten with Shift.\n\nIf windows and panels end up in a mess, choose View → Reset window and panel layout to put everything back.',
        ],
      },
      {
        t: ['Настройки', 'Settings'], k: 'Ctrl+K',
        d: [
          'В окне «Редактирование → Настройки» собраны параметры самого редактора. Каждый применяется сразу.\n\nВ группе «Основные» выбираются язык, тема (тёмная, серая или светлая) и размер текста. Он меняет только надписи, а значки инструментов и само изображение остаются прежними. В программе для компьютера здесь же можно выключить проверку обновлений при запуске, а в Windows — включить открытие файлов PSD в PhotoPane.\n\nВ группе «Рабочая область» можно выбрать «Сетку прозрачности», то есть клетку под прозрачными местами изображения. На тёмной лучше всего видны белые детали, например белый логотип. С «Прокруткой рабочей области» «Рука» сдвигает и тот снимок, который целиком помещается в окне. С «Масштабированием колёсиком мыши» колесо меняет масштаб без Ctrl, а не прокручивает изображение.\n\nВ группе «Шрифты» флажок «Разрешить скачивание шрифтов Google Fonts» разрешает брать шрифты с серверов Google. При скачивании вы передаёте Google свой IP-адрес и название шрифта. Флажок включается и сам, когда в окне вопроса нажимают «Разрешить»; пока он выключен, этот вопрос появляется перед каждым скачиванием. Уже скачанные шрифты работают и без него.\n\nВ «Производительности» задаётся, сколько шагов хранит история, от 10 до 200. Чем их меньше, тем меньше памяти уходит на большие снимки. С «Аппаратным ускорением» коррекции, фильтры, ретушь и модели ИИ работают на видеокарте. В группе «ИИ» находятся локальные модели и ключи облачных сервисов.\n\nКнопка «Сбросить все настройки» возвращает всё к исходному виду, но оставляет загруженные модели ИИ, ключи облачных сервисов и сохранённые пресеты.',
          'Edit → Settings holds the options of the editor itself. Each one applies right away.\n\nIn General, choose the language, the theme (Dark, Gray, or Light), and the text size. It changes only the words: the tool icons and the image itself stay as they are. In the desktop app you can also turn off the check for updates at startup and, on Windows, have PSD files open in PhotoPane.\n\nIn Workspace, choose the Transparency grid, the checkerboard under the transparent parts of an image. White details, such as a white logo, show best on the dark one. With Workspace scrolling on, the Hand moves even an image that fits in the window. With Zoom with scroll wheel on, the wheel zooms without Ctrl instead of scrolling the image.\n\nUnder Fonts, Allow downloading Google Fonts lets PhotoPane get fonts from Google\'s servers. When downloading, you send Google your IP address and the name of the font. The option also turns on when you click Allow in the question; while it\'s off, that question appears before every download. Fonts you\'ve already downloaded work without it.\n\nIn Performance, set how many steps History keeps, from 10 to 200. Fewer steps take less memory with large photos. Hardware acceleration runs adjustments, filters, retouching, and AI models on the graphics card. The AI group holds the local models and the cloud service keys.\n\nReset All Settings brings everything back to its defaults but keeps downloaded AI models, cloud service keys, and saved presets.',
        ],
      },
      {
        t: ['Перенос настроек', 'Transfer Settings'],
        d: [
          'Настройки можно сохранить в файл, чтобы взять их на другой компьютер или вернуть после переустановки. Это делается в «Редактирование → Настройки». В группе «Перенос настроек» кнопка «Экспортировать настройки…» создаёт такой файл, а «Импортировать настройки…» загружает его. Перед импортом PhotoPane показывает, что будет заменено, и применяет новые настройки сразу, без перезапуска.\n\nВ файл попадают параметры программы и инструментов, пресеты коррекции, наборы кадрирования, параметры пакетной обработки, тема, размер текста, язык и недавние цвета. Пресеты и наборы кадрирования из файла добавляются к вашим (одноимённые заменяются). Согласие на загрузку шрифтов Google, недавние файлы, расположение окон и панелей и учёт расходов на облачные сервисы остаются на этом компьютере.\n\nAPI-ключи по умолчанию в файл не попадают. Если отметить «Включить API-ключи, зашифровав их паролем», они шифруются заданным вами паролем, и при импорте его нужно ввести. В открытом виде ключей в файле не бывает.',
          'You can save your settings to a file to take them to another computer or bring them back after reinstalling. This is done in Edit → Settings. Under Transfer Settings, Export Settings… saves such a file and Import Settings… loads it. Before importing, PhotoPane shows what will be replaced, and the new settings apply right away, with no restart.\n\nThe file holds the app and tool options, Adjust presets, crop presets, batch processing options, the theme, the text size, the language, and recent colors. Presets and crop presets from the file are added to yours (ones with the same name are replaced). Your answer about downloading Google Fonts, recent files, the window and panel layout, and the record of cloud spending stay on this computer.\n\nAPI keys are left out by default; if you turn on the option to include them, they\'re encrypted with a password you set, and you\'ll need it to import them. The file never holds a key in plain text.',
        ],
      },
    ],
  },
  {
    id: 'tools', t: ['Инструменты', 'Tools'],
    intro: [
      'Параметры выбранного инструмента находятся на панели под главным меню. У кистей их можно открыть и прямо на холсте, кликнув правой кнопкой мыши, а размер меняют клавиши [ и ].\n\nИнструмент, которым вы не пользуетесь, можно убрать с панели: кликните по нему правой кнопкой мыши и выберите «Скрыть с панели инструментов». Скрытые инструменты собираются под кнопкой «•••» в конце панели. Там их можно выбрать или вернуть на место, а их клавиши работают как прежде. Пока выбран скрытый инструмент, его кнопка видна после «•••»; правый клик по ней открывает меню с пунктами «Вернуть на панель инструментов» и «Показать справку».\n\n«Показать справку» в меню любого инструмента открывает это окно на его описании.',
      'The options of the selected tool are in the bar below the menus. For brushes, you can also open them right on the canvas with a right-click, and the [ and ] keys change the size.\n\nYou can take a tool you don\'t use off the toolbar: right-click it and choose Hide from Toolbar. Hidden tools are kept under the ••• button at the end of the toolbar. There you can pick them or put them back, and their keys work as before. While a hidden tool is selected, its button appears after •••; right-click it for a menu with Return to Toolbar and Show Help.\n\nShow Help in the menu of any tool opens this window at its description.',
    ],
    items: [
      {
        id: 'tool.move', t: ['Перемещение', 'Move'], k: 'V',
        d: [
          'Двигает слои по холсту. Наведите курсор на объект, и рамка покажет, какой слой сдвинется. С Shift он движется строго по горизонтали или вертикали. Стрелки сдвигают слой на 1 пиксель, а с Shift — на 10.\n\nЕсли снять флажок «Автовыбор слоя», двигается тот слой, который выбран в панели «Слои», где бы ни был курсор. Чтобы всё-таки взять слой под курсором, зажмите Ctrl. Когда на холсте есть выделение, перемещается только выделенный фрагмент, а с Alt — его копия.\n\nЕсли в меню «Просмотр» включена «Привязка», слой прилипает к холсту, направляющим и другим объектам. Чтобы отключить её на время, зажмите Ctrl, когда уже начали тянуть.\n\nКнопки на панели параметров выравнивают слой по краям и центру холста или выделения, а несколько выбранных слоёв — друг по другу. Там же есть поворот и отражение, отдельно для слоя и для всего холста.\n\nСлой можно перетащить и в другой документ. Об этом рассказано в разделе «Слои».',
          'Moves layers on the canvas. Point at an object, and a frame shows which layer will move. Hold Shift to keep it straight across or straight up and down. The arrow keys move the layer by 1 pixel, or by 10 with Shift.\n\nWith Auto-Select turned off, the layer selected in the Layers panel moves, wherever the pointer is. To take the layer under the pointer after all, hold Ctrl. When there is a selection on the canvas, only the selected piece moves, or a copy of it if you hold Alt.\n\nWith View → Snap on, the layer sticks to the canvas, to guides, and to other objects. To turn that off for a moment, hold Ctrl once you have started dragging.\n\nThe buttons in the options bar align the layer to the edges and center of the canvas or of a selection, and several selected layers to each other. Rotate and flip are there too, for the layer and for the whole canvas separately.\n\nYou can also drag a layer into another document. The Layers section tells you how.',
        ],
      },
      {
        id: 'tool.marquee', t: ['Выделение', 'Marquee'], k: 'M',
        d: [
          'Выделяет прямоугольную или эллиптическую область. Выберите форму на панели параметров и протяните её мышью. Если по ходу рисования зажать Shift, получится квадрат или круг, а с Alt область растёт от центра. «Растушёвка» делает край выделения мягким.\n\nКогда выделение уже есть, новая область заменяет его. Чтобы добавить её к нему, зажмите Shift ещё до начала рисования, чтобы вычесть — Alt, а чтобы оставить только общую часть — Shift+Alt. То же делают кнопки режимов на панели параметров.\n\nГотовое выделение можно перетащить мышью или сдвинуть стрелками. Клик снаружи снимает его.',
          'Selects a rectangular or elliptical area. Choose the shape in the options bar and drag. While dragging, hold Shift for a square or a circle, or Alt to grow the area from the center. Feather softens the edge of the selection.\n\nWhen there is a selection already, a new area replaces it. Hold Shift before you start to add the area to it, Alt to subtract, or Shift+Alt to keep only what they share. The mode buttons in the options bar do the same.\n\nYou can drag a finished selection or move it with the arrow keys. A click outside it removes it.',
        ],
      },
      {
        id: 'tool.lasso', t: ['Лассо', 'Lasso'], k: 'L',
        d: [
          'Выделяет область любой формы. На панели параметров можно выбрать один из трёх видов лассо.\n\nОбычным лассо обведите область от руки, не отпуская кнопку мыши. Прямолинейное соединяет ваши клики прямыми линиями, а с Shift линия идёт строго по горизонтали, вертикали или диагонали. Магнитное само находит край: кликните на границе объекта и ведите курсор вдоль неё, не нажимая кнопку. Там, где край плохо виден, поставьте точку кликом.\n\nЧтобы замкнуть прямолинейный или магнитный контур, нажмите Enter, сделайте двойной клик или кликните по первой точке. Backspace или Ctrl+Z убирает последнюю точку, Esc отменяет весь контур. Любую точку можно перетащить с зажатым Ctrl, и магнитный контур рядом с ней заново ляжет вдоль края.\n\nЕсли контур замкнулся случайно, сразу нажмите Ctrl+Z. Он откроется снова со всеми точками, и его можно будет продолжить.',
          'Selects an area of any shape. Choose one of the three kinds of lasso in the options bar.\n\nWith the freehand lasso, draw around the area with the mouse button held. The polygonal lasso joins your clicks with straight lines, and Shift keeps the line horizontal, vertical, or diagonal. The magnetic lasso finds the edge by itself: click the border of an object and move along it without holding the button. Where the edge is hard to see, click to set a point.\n\nTo close a polygonal or magnetic outline, press Enter, double-click, or click its first point. Backspace or Ctrl+Z removes the last point, and Esc cancels the whole outline. Hold Ctrl to drag any point, and a magnetic outline finds the edge again on both sides of it.\n\nIf the outline closed by accident, press Ctrl+Z right away. It opens again with all its points, and you can go on.',
        ],
      },
      {
        id: 'tool.wand', t: ['Волшебная палочка', 'Magic Wand'], k: 'W',
        d: [
          'Выделяет одним кликом область похожего цвета. «Допуск» решает, насколько оттенки могут отличаться от того, по которому вы кликнули. Если захватило лишнее, уменьшите его.\n\nС флажком «Смежные пиксели» выделяется только участок вокруг места клика, без него — этот цвет по всему изображению. С флажком «Образец со всех слоёв» палочка видит всю картинку, а не только текущий слой.',
          'Selects an area of similar color with one click. Tolerance decides how far shades may differ from the one you clicked. If it takes too much, lower it.\n\nWith Contiguous on, only the patch around your click is selected; with it off, that color is selected across the whole image. With Sample All Layers on, the wand sees the whole picture, not just the current layer.',
        ],
      },
      {
        id: 'tool.crop', t: ['Кадрирование', 'Crop'], k: 'C',
        d: [
          'Обрезает изображение по рамке. Потяните рамку за край или угол, чтобы внутри осталось нужное. Enter или двойной клик применяют кадрирование, Esc убирает рамку, а новую можно протянуть мышью. Стрелки сдвигают рамку.\n\nПропорции выбираются в списке на панели параметров: свободные, исходные, популярные форматы или точный размер в пикселях, под который подгонится результат. Там же можно создать свой набор. Чтобы переименовать, изменить, переставить или удалить свои наборы, выберите «Редактировать наборы». Нужные пропорции или размер можно и ввести в поля рядом со списком.\n\nShift сохраняет пропорции рамки. Alt меняет размер относительно центра: противоположная сторона сдвигается на столько же. Если в меню «Просмотр» включена «Привязка», рамка прилипает к краям и центру холста и к направляющим, а у изображения с прозрачными полями — ещё и к крайним непрозрачным пикселям с каждой стороны. Так поля отрезаются точно.\n\nРамку можно вытянуть и за край холста. Чем заполнить новое место, решает список «Расширение»: оставить прозрачным, залить фоновым цветом, заполнить с учётом содержимого прямо на вашем компьютере или дорисовать облачным ИИ. При заполнении с учётом содержимого используются изображения со всех видимых слоёв, кроме текста. Поэтому иногда полезно скрыть тот или иной слой, чтобы он не повлиял на новое место. Если снять флажок «Удалить отсечённые пиксели», обрезанные части слоёв сохранятся за краем холста.',
          'Trims the image to a frame. Drag an edge or a corner of the frame until it holds what you want to keep. Press Enter or double-click to apply, Esc to clear the frame; then you can drag out a new one. The arrow keys move the frame.\n\nChoose the proportions from the list in the options bar: free, original, common formats, or an exact size in pixels that the result is scaled to. You can create a preset of your own there too. To rename, change, reorder, or delete your presets, choose Edit Presets. You can also type the proportions or the size you need in the fields next to the list.\n\nHold Shift to keep the proportions of the frame, or Alt to resize it from the center: the opposite side moves by the same amount. With View → Snap on, the frame sticks to the edges and center of the canvas and to guides. In an image with transparent margins, it also sticks to the outermost pixels on each side that are not transparent, so you can trim the margins off exactly.\n\nYou can also pull the frame past the edge of the canvas. The Extend list decides what fills the new space: transparency, the background color, a content-aware fill made on your computer, or cloud AI. The content-aware fill takes in all visible layers except text, so it sometimes helps to hide a layer that shouldn\'t affect the new space. If you turn off Delete cropped pixels, the trimmed parts of layers are kept beyond the edge of the canvas.',
        ],
      },
      {
        id: 'tool.perspCrop', t: ['Кадрирование перспективы', 'Perspective Crop'],
        d: [
          'Выпрямляет то, что снято под углом: страницу, картину на стене, экран. Перетащите углы рамки на углы объекта и нажмите Enter или дважды кликните внутри рамки. Объект станет ровным прямоугольником и займёт весь документ.\n\nEsc убирает рамку, а новую можно протянуть мышью. Завести угол за диагональ рамки нельзя, он скользит вдоль неё. Если в документе есть текстовые слои, программа сначала спросит, растрировать ли их: после этого кадрирования править их как текст уже нельзя.',
          'Straightens something shot at an angle: a page, a painting on a wall, a screen. Drag the corners of the frame onto the corners of the object, then press Enter or double-click inside the frame. The object becomes an even rectangle that fills the document.\n\nEsc clears the frame, and you can drag out a new one. A corner can\'t go past the diagonal of the frame; it slides along it. If the document has text layers, PhotoPane first asks whether to rasterize them: after this crop they can no longer be edited as text.',
        ],
      },
      {
        id: 'tool.eyedropper', t: ['Пипетка', 'Eyedropper'], k: 'I',
        d: [
          'Берёт цвет с изображения. Клик делает этот цвет основным, а клик с зажатым Alt — фоновым.\n\nВ параметрах можно выбрать, брать цвет одной точки или средний цвет области 3×3 или 5×5 пикселей, и смотреть на все слои или только на текущий. Когда выбрана кисть, Alt включает пипетку на время.',
          'Picks a color from the image. Click to make it the foreground color, or hold Alt and click to make it the background color.\n\nIn the options, choose whether to take the color of a single point or the average of a 3×3 or 5×5 pixel area, and whether to look at all layers or only the current one. With the Brush selected, hold Alt to use the Eyedropper for a moment.',
        ],
      },
      {
        id: 'tool.heal', t: ['Точечная восстанавливающая кисть', 'Spot Healing Brush'], k: 'J',
        d: [
          'Убирает пятна, пылинки и небольшие лишние детали. Закрасьте нужное место кистью чуть крупнее самого дефекта. Когда вы отпустите кнопку мыши, это место заполнится текстурой вокруг него и подстроится по цвету.',
          'Removes spots, dust, and small unwanted details. Paint over the flaw with a brush slightly larger than it. When you release the mouse button, the area fills with texture from around it and blends in color.',
        ],
      },
      {
        id: 'tool.brush', t: ['Кисть', 'Brush'], k: 'B',
        d: [
          'Рисует основным цветом. Клавиши [ и ] меняют размер, Shift+[ и Shift+] — жёсткость края. «Непрозрачность» относится ко всему мазку, а «Нажим» решает, сколько краски ложится за один проход.\n\nЧтобы провести прямую линию от последней точки, кликните с зажатым Shift. С зажатым Alt кисть на время становится пипеткой. Если вы рисуете на графическом планшете, пригодится флажок «Нажим пера влияет на размер».',
          'Paints with the foreground color. The [ and ] keys change the size, Shift+[ and Shift+] change how hard the edge is. Opacity applies to the whole stroke, and Flow decides how much paint each pass lays down.\n\nTo draw a straight line from the last point, hold Shift and click. While you hold Alt, the brush becomes the Eyedropper. If you draw on a tablet, try Pen pressure controls size.',
        ],
      },
      {
        id: 'tool.replace', t: ['Замена цвета', 'Color Replacement'],
        d: [
          'Перекрашивает предмет, а свет и тени на нём оставляет: например, меняет цвет одежды или глаз. Выберите основной цвет и проведите кистью по тому, что нужно перекрасить.\n\n«Допуск» решает, насколько похожие оттенки тоже сменятся. Режим «Образец: непрерывно» всё время берёт заменяемый цвет под курсором, а «Образец: однократно» запоминает тот, с которого начался мазок.',
          'Recolors an object but keeps its light and shade: it can change the color of clothing or eyes, for example. Choose a foreground color and brush over what you want to recolor.\n\nTolerance decides how similar a shade must be to change too. Sampling: continuous keeps taking the color to replace from under the pointer, and Sampling: once remembers the one your stroke began with.',
        ],
      },
      {
        id: 'tool.stamp', t: ['Штамп', 'Clone Stamp'], k: 'S',
        d: [
          'Копирует часть изображения в другое место. Кликните с зажатым Alt там, откуда нужно копировать, а потом рисуйте там, где нужна копия. Ещё до клика под кистью видно, что она нарисует, а маленький крестик показывает, откуда это берётся.\n\nС флажком «Выравн.» источник сдвигается вместе с кистью от мазка к мазку, без него каждый мазок начинается с одного и того же места. «Образец со всех слоёв» копирует всю видимую картинку, а не только текущий слой.',
          'Copies part of the image to another place. Hold Alt and click where you want to copy from, then paint where you want the copy. Before you click, you can already see under the brush what it will paint, and a small cross shows where that comes from.\n\nWith Aligned on, the source moves along with the brush from stroke to stroke; with it off, every stroke starts from the same place. Sample All Layers copies the whole visible picture, not just the current layer.',
        ],
      },
      {
        id: 'tool.eraser', t: ['Ластик', 'Eraser'], k: 'E',
        d: [
          'Стирает пиксели текущего слоя, и на их месте остаётся прозрачность. Размер, жёсткость и непрозрачность настраиваются так же, как у кисти.\n\nНа маске слоя ластик работает как чёрная кисть, то есть скрывает участки. Если у слоя закреплены прозрачные пиксели, он не стирает, а рисует фоновым цветом.',
          'Erases pixels of the current layer and leaves transparency in their place. Its size, hardness, and opacity work the same way as the Brush\'s.\n\nOn a layer mask, the Eraser works like a black brush: it hides areas. If the transparent pixels of a layer are locked, it doesn\'t erase but paints with the background color.',
        ],
      },
      {
        id: 'tool.gradient', t: ['Градиент', 'Gradient'], k: 'G',
        d: [
          'Плавно переводит основной цвет в фоновый или в прозрачность. Проведите линию по холсту: она задаёт направление и длину перехода. С Shift линия идёт строго по горизонтали, вертикали или диагонали. Радиальный градиент расходится кругами от начала линии.\n\nФлажок «Инверсия» меняет цвета местами. Если есть выделение, градиент ложится только внутри него.',
          'Blends the foreground color into the background color or into transparency. Drag a line across the canvas: it sets the direction and length of the blend. Hold Shift to keep the line horizontal, vertical, or diagonal. A radial gradient spreads in circles from the start of the line.\n\nReverse swaps the colors. When there is a selection, the gradient stays inside it.',
        ],
      },
      {
        id: 'tool.bucket', t: ['Заливка', 'Paint Bucket'],
        d: [
          'Заливает основным цветом участок, по которому вы кликнули, вместе с похожими оттенками вокруг. «Допуск», «Сглаживание», «Смежные пиксели» и «Образец со всех слоёв» работают так же, как у «Волшебной палочки».',
          'Fills the area you click, along with similar shades around it, with the foreground color. Tolerance, Anti-alias, Contiguous, and Sample All Layers work the same way as for the Magic Wand.',
        ],
      },
      {
        id: 'tool.blur', t: ['Размытие, резкость и палец', 'Blur, Sharpen, and Smudge'], k: 'R',
        d: [
          'Три кисти для отдельных мест снимка. «Размытие» смягчает детали, «Резкость» делает их чётче, а «Палец» тянет и смешивает цвета вслед за курсором. «Интенсивность» задаёт силу одного прохода, а повторные мазки усиливают действие.\n\nКлавиша R выбирает «Размытие». Для «Резкости» и «Пальца» есть кнопки на панели инструментов.',
          'Three brushes for touching up parts of a photo. Blur softens details, Sharpen makes them crisper, and Smudge drags and mixes colors along with the pointer. Strength sets how much one pass does, and going over the same place again adds to it.\n\nPress R for Blur. Sharpen and Smudge have buttons in the toolbar.',
        ],
      },
      {
        id: 'tool.dodge', t: ['Осветлитель и затемнитель', 'Dodge and Burn'], k: 'O',
        d: [
          '«Осветлитель» делает отдельные места снимка светлее, «Затемнитель» — темнее. В параметрах выберите, что менять: тени, средние тона или света. «Экспонир.» задаёт силу одного прохода.\n\nКлавиша O выбирает «Осветлитель». Для «Затемнителя» есть кнопка на панели инструментов.',
          'Dodge makes parts of a photo lighter, Burn makes them darker. In the options, choose what to change: shadows, midtones, or highlights. Exposure sets how much one pass does.\n\nPress O for Dodge. Burn has a button in the toolbar.',
        ],
      },
      {
        id: 'tool.text', t: ['Текст', 'Type'], k: 'T',
        d: [
          'Кликните по холсту и набирайте строку или протяните рамку для абзаца, где строки переносятся сами. Закончив, нажмите Esc или Ctrl+Enter либо кликните вне текста. Ctrl+S сохраняет документ, не прерывая набор. Чтобы исправить готовый текст, кликните по нему этим же инструментом.\n\nШрифт, начертание, размер, цвет, курсив, подчёркивание, зачёркивание, выравнивание и расстояния между строками («Интерлиньяж») и буквами («Межбуквенный») задаются на панели параметров. Они меняют выделенные буквы, а если ничего не выделено, то весь текст. Выравнивание всегда относится ко всему тексту.\n\nЦвет текста — это основной цвет. Пока вы правите текст, основной цвет показывает цвет букв у курсора, а выбранный новый перекрашивает выделенные буквы или весь текст. Когда текст не редактируется, основной цвет относится только к следующему тексту, а готовые остаются прежними.\n\nКроме системных шрифтов, в списке есть коллекция Google Fonts, в том числе с кириллицей. Эти шрифты скачиваются с серверов Google, когда вы выбираете шрифт в списке, нажимаете «Скачать все» или соглашаетесь скачать шрифты открытого файла PSD. Сначала PhotoPane спросит разрешения: при скачивании вы передаёте Google свой IP-адрес и название шрифта. После «Разрешить» этот вопрос больше не задаётся; после «Не разрешать» ничего не скачивается, а при следующей попытке вопрос появится снова. Разрешение включается и отзывается в «Настройках», в группе «Шрифты». Сам список в интернет не обращается, а скачанный шрифт дальше работает без интернета.',
          'Click the canvas and type a line, or drag a box for a paragraph whose lines wrap by themselves. When you\'re done, press Esc or Ctrl+Enter, or click outside the text. Ctrl+S saves the document without interrupting your typing. To edit existing text, click it with the same tool.\n\nThe font, weight, size, color, italic, underline, strikethrough, alignment, and the spacing of lines (Leading) and letters (Tracking) are in the options bar. They change the selected letters, or the whole text when none are selected. Alignment always applies to the whole text.\n\nThe text color is the foreground color. While you edit text, the foreground color shows the color of the letters at the cursor, and a new one you pick recolors the selected letters or the whole text. When no text is being edited, the foreground color applies only to the next text you add, and existing text stays as it is.\n\nBesides system fonts, the list has the Google Fonts collection. These fonts are downloaded from Google\'s servers when you pick a font in the list, click Download all, or agree to download the fonts of a PSD file you\'ve opened. Before downloading, PhotoPane asks for your permission: when downloading, you send Google your IP address and the name of the font. After Allow, this question isn\'t asked again; after Don\'t Allow, nothing is downloaded, and you\'ll be asked again next time. You can turn the permission on or off in Settings, under Fonts. The list itself never goes online, and a downloaded font works without the internet from then on.',
        ],
      },
      {
        id: 'tool.shape', t: ['Фигура', 'Shape'], k: 'U',
        d: [
          'Рисует прямоугольник, эллипс, треугольник или линию. Выберите фигуру на панели параметров и протяните её мышью. С Shift получится квадрат или круг, а линия идёт строго по горизонтали, вертикали или диагонали. С Alt фигура растёт от центра, на линию это не действует. Углы прямоугольника можно скруглить.\n\nФигура заливается основным цветом и обводится фоновым, а линия рисуется основным. Чтобы появилась обводка, задайте её толщину.\n\nПо умолчанию фигура ложится на текущий слой, и на одном слое их может быть несколько. Чтобы каждая рисовалась на отдельном, выберите в параметрах «Новый слой».',
          'Draws a rectangle, an ellipse, a triangle, or a line. Choose the shape in the options bar and drag. Hold Shift for a square or a circle, or to keep a line horizontal, vertical, or diagonal. Hold Alt to draw from the center; this doesn\'t apply to lines. You can round the corners of a rectangle.\n\nA shape is filled with the foreground color and stroked with the background color, and a line is drawn in the foreground color. To add a stroke, set its width.\n\nBy default a shape goes onto the current layer, so one layer can hold several. To draw each on a layer of its own, choose New layer in the options.',
        ],
      },
      {
        id: 'tool.hand', t: ['Рука', 'Hand'], k: 'H',
        d: [
          'Сдвигает изображение в окне. Его можно увести далеко за край, на виду всегда останется узкая полоска. Двойной клик по холсту показывает изображение целиком. При любом другом инструменте «Рука» включается, пока зажат пробел.\n\nСнимок, который целиком помещается в окне, «Рука» двигает, только если включить в настройках «Прокрутку рабочей области».',
          'Moves the image in the window. You can take it far past the edge: a narrow strip always stays in view. Double-click the canvas to see the whole image. With any other tool, you get the Hand while you hold Space.\n\nAn image that fits in the window moves only if you turn on Workspace scrolling in Settings.',
        ],
      },
    ],
  },
  {
    id: 'selection', t: ['Выделение', 'Selection'],
    intro: [
      'Пока на холсте есть выделение, кисти, заливки, коррекции и фильтры действуют только внутри него. Чтобы открыть команды из этого раздела, выберите инструмент выделения и кликните по холсту правой кнопкой мыши. У многих есть и клавиши.',
      'While there is a selection on the canvas, brushes, fills, adjustments, and filters work only inside it. To find the commands in this section, choose a selection tool and right-click the canvas. Many of them have keys as well.',
    ],
    items: [
      {
        t: ['Выделить всё, отменить и инвертировать выделение', 'Select all, deselect, and invert'], k: 'Ctrl+A, Ctrl+D, Ctrl+Shift+I',
        d: [
          'Ctrl+A выделяет весь холст, Ctrl+D снимает выделение, а Ctrl+Shift+D возвращает последнее снятое. Ctrl+Shift+I меняет местами выделенное и невыделенное. Это пригодится, когда выделить фон проще, чем сам объект.',
          'Ctrl+A selects the whole canvas, Ctrl+D removes the selection, and Ctrl+Shift+D brings the last one back. Ctrl+Shift+I swaps what is selected and what isn\'t, which helps when the background is easier to select than the object itself.',
        ],
      },
      {
        t: ['Растушёвка, расширить, сжать и сгладить', 'Feather, expand, contract, and smooth'], k: 'Shift+F6',
        d: [
          'Эти команды поправляют край выделения. «Растушёвка» делает его мягким, «Расширить» и «Сжать» сдвигают его наружу или внутрь на заданное число пикселей, а «Сгладить» убирает зубцы и мелкие неровности.',
          'These commands adjust the edge of a selection. Feather makes it soft, Expand and Contract move it out or in by the number of pixels you set, and Smooth removes jagged corners and small bumps.',
        ],
      },
      {
        t: ['Выделить пиксели слоя', 'Select layer pixels'],
        d: [
          'Выделяет всё непрозрачное, что есть на текущем слое. То же самое делает клик с зажатым Ctrl по миниатюре слоя в панели «Слои».',
          'Selects everything on the current layer that isn\'t transparent. Holding Ctrl and clicking the layer\'s thumbnail in the Layers panel does the same.',
        ],
      },
      {
        t: ['Трансформировать выделенную область', 'Transform selection'],
        d: [
          'Меняет размер контура выделения, поворачивает и искажает его. Пиксели слоя при этом остаются на месте.',
          'Resizes, rotates, and distorts the outline of the selection. The pixels of the layer stay where they are.',
        ],
      },
      {
        t: ['Скопировать и вырезать на новый слой', 'Layer via Copy and via Cut'], k: 'Ctrl+J, Ctrl+Shift+J',
        d: [
          'Помещает выделенный фрагмент на отдельный слой. Ctrl+J копирует его, а Ctrl+Shift+J вырезает из исходного слоя. Если ничего не выделено, Ctrl+J делает дубликат всего слоя.',
          'Puts the selected piece on a layer of its own. Ctrl+J copies it, and Ctrl+Shift+J cuts it out of the original layer. With nothing selected, Ctrl+J duplicates the whole layer.',
        ],
      },
      {
        t: ['Выполнить заливку и обводку', 'Fill and stroke'], k: 'Shift+F5',
        d: [
          '«Выполнить заливку» закрашивает выделение нужным цветом: основным, фоновым, белым, чёрным, серым или любым другим. Режим «С учётом содержимого» вместо цвета достраивает это место по изображению вокруг. Так убирают лишние предметы. Быстро залить без окна можно клавишами Alt+Backspace (основным цветом) и Ctrl+Backspace (фоновым). А чтобы по вашему описанию появилось что-то новое, выберите в меню выделения «Генеративная заливка (ИИ)»: о ней рассказано в разделе «ИИ-функции».\n\n«Выполнить обводку» проводит по границе выделения линию нужной толщины и цвета: внутри, по центру или снаружи.',
          'Fill paints the selection with the color you need: foreground, background, white, black, gray, or any other. Content-Aware uses no color; it rebuilds the area from the image around it, which is how you remove unwanted objects. To fill without opening the window, press Alt+Backspace (foreground color) or Ctrl+Backspace (background color). To have something new drawn from your description, choose Generative Fill (AI) in the selection\'s menu; it is described in the AI features section.\n\nStroke draws a line of the width and color you choose along the edge of the selection: inside, centered, or outside.',
        ],
      },
      {
        t: ['Выделить объект (ИИ)', 'Select Subject (AI)'],
        d: [
          'Находит на слое главный объект, например человека, животное или вещь, и выделяет его. Команда есть и в меню «Изображение».\n\nЕсли нужен другой объект, грубо обведите его любым инструментом выделения, кликните внутри правой кнопкой мыши и выберите «Выделить объект в этой области». Искать PhotoPane будет только внутри выделения.\n\nЕсли выбрано несколько слоёв, объект ищется на каждом из них. Это делает модель на вашем компьютере или облачный сервис, способы те же, что у команды «Удалить фон» в разделе «ИИ-функции».',
          'Finds the main subject on a layer, such as a person, an animal, or a thing, and selects it. The command is in the Image menu too.\n\nIf you need a different object, draw a rough selection around it with any selection tool, right-click inside, and choose Select Subject in This Area. PhotoPane then searches only inside the selection.\n\nWith several layers selected, it looks for a subject on each of them. The work is done by a model on your computer or by a cloud service; the engines are the same as for Remove Background in the AI features section.',
        ],
      },
    ],
  },
  {
    id: 'layers', t: ['Слои', 'Layers'],
    intro: [
      'Слои лежат друг на друге, как прозрачные листы, и каждый можно править отдельно. Кнопки внизу панели связывают слои, открывают стиль слоя, добавляют маску, создают группу, новый слой или дубликат и удаляют выбранное. Чтобы увидеть все команды, кликните по строке слоя правой кнопкой мыши.',
      'Layers lie on top of one another like transparent sheets, and you can edit each one separately. The buttons at the bottom of the panel link layers, open Layer Style, add a mask, create a group, a new layer, or a duplicate, and delete what is selected. To see all the commands, right-click a layer\'s row.',
    ],
    items: [
      {
        t: ['Порядок и видимость', 'Order and visibility'], k: 'Ctrl+[, Ctrl+]',
        d: [
          'Чтобы слой оказался выше или ниже других, перетащите его в списке или нажмите Ctrl+] или Ctrl+[. С зажатым Shift эти клавиши переносят слой сразу на самый верх или в самый низ. Значок глаза прячет слой и показывает его снова, а двойной клик по названию позволяет его переименовать.\n\nКогда на холсте нет выделения, Delete или Backspace удаляет выбранный слой.\n\nВ длинном списке помогают цветные метки. Кликните по слою или группе правой кнопкой мыши и выберите «Цвет». Метка сохраняется в PSD.',
          'To put a layer above or below others, drag it in the list or press Ctrl+] or Ctrl+[. With Shift, these keys take the layer straight to the top or bottom. The eye icon hides a layer and shows it again, and double-clicking the name lets you rename it.\n\nWhen there is no selection on the canvas, Delete or Backspace deletes the selected layer.\n\nIn a long list, color labels help. Right-click a layer or group and choose Color. The label is saved in the PSD.',
        ],
      },
      {
        t: ['Несколько слоёв сразу', 'Several layers at once'],
        d: [
          'Чтобы выбрать несколько слоёв, кликайте по ним с зажатым Ctrl, а чтобы выбрать сразу целый ряд, кликните по первому и с зажатым Shift по последнему.\n\nВместе их можно двигать на холсте, перетаскивать в списке и на кнопки внизу панели, трансформировать, поворачивать, отражать, удалять и дублировать, менять им порядок, режим наложения и непрозрачность, закреплять прозрачные пиксели, вставлять и очищать стиль, растрировать. Обтравочная маска применяется ко всем, кроме нижнего: он остаётся основой.\n\nФильтры, коррекции, «Стиль слоя», маски, заливка, обводка и «Вырезать» работают только с одним слоем, поэтому, пока выбрано несколько, они недоступны. Если на холсте есть выделение, это относится и к клавишам Delete, Ctrl+J и Ctrl+Shift+J.',
          'To select several layers, hold Ctrl and click them. To select a whole run of them, click the first one, then hold Shift and click the last.\n\nYou can then move them together on the canvas and drag them in the list or onto the buttons at the bottom of the panel. You can also transform, rotate, flip, delete, and duplicate them, change their order, blend mode, and opacity, lock their transparent pixels, paste or clear a style, and rasterize them. A clipping mask applies to all but the lowest one, which stays the base.\n\nFilters, adjustments, Layer Style, masks, Fill, Stroke, and Cut work on one layer only, so they are unavailable while several are selected. With a selection on the canvas, the same goes for Delete, Ctrl+J, and Ctrl+Shift+J.',
        ],
      },
      {
        t: ['Связанные слои', 'Linked layers'],
        d: [
          'Связанные слои двигаются, поворачиваются и трансформируются вместе, даже если выбран только один из них. Чтобы связать слои, выберите их и нажмите кнопку с цепочкой внизу панели. Та же кнопка их отвязывает.\n\nЦепочка в строке отмечает слои, которые сдвинутся вместе с выбранным. Чтобы выбрать их все, кликните по слою правой кнопкой мыши и нажмите «Выделить связанные слои». Связь сохраняется в PSD.',
          'Linked layers move, rotate, and transform together, even when only one of them is selected. To link layers, select them and click the chain button at the bottom of the panel. The same button unlinks them.\n\nA chain on a row marks the layers that will move with the selected one. To select them all, right-click a layer and choose Select Linked Layers. The link is saved in the PSD.',
        ],
      },
      {
        t: ['Перенос слоя в другой документ', 'Copying a layer to another document'],
        d: [
          'Слой можно скопировать в другой открытый документ. Перетащите его с холста инструментом «Перемещение» или прямо из панели «Слои» на вкладку этого документа и отпустите, когда она подсветится. Копия встанет по центру. Если отпустить слой с холста с зажатым Shift, копия окажется на том же месте, где он был.\n\nЕсли задержать слой с холста над вкладкой, документ откроется, и копию можно отпустить уже над ним. Когда есть выделение, с холста копируется только выделенный фрагмент.\n\nОтпустите слой на «+» или на пустой вкладке, и из него получится новый документ без фона. Его размер совпадёт с видимым содержимым слоя вместе с тенью и обводкой стиля. Исходный документ не изменится.',
          'You can copy a layer into another open document. Drag it from the canvas with the Move tool, or straight from the Layers panel, onto that document\'s tab, and release when the tab lights up. The copy is centered. If you release a layer from the canvas with Shift held, the copy keeps the same place.\n\nIf you hold a layer from the canvas over the tab for a moment, that document is shown, and you can release the copy over it. When there is a selection, only the selected piece is copied from the canvas.\n\nRelease a layer on + or on an empty tab to make a new document of it, with no background. Its size matches what the layer shows, including the shadow and stroke of its style. The original document doesn\'t change.',
        ],
      },
      {
        t: ['Граница слоя', 'Layer edges'],
        d: [
          'Показывает, где на изображении лежит каждый слой. Включите «Просмотр → Показать границу слоя», и тонкая синяя рамка обведёт слои, выбранные в панели «Слои». Рамка посветлее появится у слоя, на строку которого вы навели курсор.',
          'Shows where each layer lies in the image. Turn on View → Show Layer Edges, and a thin blue frame surrounds the layers selected in the Layers panel. A lighter frame appears around the layer whose row you point at.',
        ],
      },
      {
        t: ['Режим наложения, непрозрачность и закрепление', 'Blend mode, opacity, and lock'], k: '/',
        d: [
          'Эти элементы находятся над списком слоёв. Режим наложения решает, как слой смешивается с тем, что лежит под ним. «Умножение» затемняет, и белый цвет исчезает, а «Экран» осветляет, и исчезает чёрный. «Перекрытие» и «Мягкий свет» усиливают контраст. «Цветность» переносит со слоя только цвет, а «Яркость» — только светотень.\n\nЧем меньше «Непрозр.», тем прозрачнее слой. Замок закрепляет прозрачные пиксели: кисти и заливки тогда закрашивают только то, что на слое уже есть.',
          'These controls are above the list of layers. The blend mode decides how a layer mixes with what lies under it. Multiply darkens and makes white disappear, while Screen lightens and makes black disappear. Overlay and Soft Light add contrast. Color takes only the color from the layer, and Luminosity only its light and shade.\n\nLower Opacity to make the layer more transparent. The lock protects transparent pixels: brushes and fills then paint only over what the layer already has.',
        ],
      },
      {
        t: ['Маска слоя', 'Layer mask'],
        d: [
          'Маска прячет части слоя, но не стирает их. Добавьте её кнопкой внизу панели и рисуйте на ней кистью: чёрный цвет скрывает, белый показывает, серый делает полупрозрачным. Если перед этим что-то выделить, маска появится сразу по форме выделения.\n\nЧтобы вернуться к маске позже, кликните по её миниатюре, а чтобы снова править сам слой — по миниатюре слоя. Клик с Ctrl по миниатюре маски превращает её в выделение, а клик с Shift отключает её на время. Команды «Применить маску» и «Удалить маску» есть в меню, которое открывается кликом по слою правой кнопкой мыши.\n\nПока выбрана маска, меняется только она, а пиксели слоя остаются прежними. Кисти, заливки, фильтры, «Коррекция» и «Штамп» работают с её оттенками серого, «Свободное трансформирование» и «Перемещение» с выделением двигают её содержимое, а «Копировать» и «Вырезать» берут её как чёрно-белую картинку. «Волшебная палочка» и «Пипетка» тоже видят маску, если не включён образец со всех слоёв. Недоступны «Замена цвета», «Точечная восстанавливающая кисть» и команды, которые меняют только цвет.\n\nПока выбрана маска, Delete без выделения удаляет её, а с выделением скрывает выделенную область. Маска группы устроена так же.',
          'A mask hides parts of a layer without erasing them. Add one with the button at the bottom of the panel and paint on it with a brush: black hides, white shows, and gray makes the layer half transparent. If you select something first, the mask takes the shape of the selection right away.\n\nTo get back to the mask later, click its thumbnail; to edit the layer itself again, click the layer\'s thumbnail. Ctrl+click on the mask\'s thumbnail turns the mask into a selection, and Shift+click turns it off for a while. Apply Mask and Delete Mask are in the menu that opens when you right-click the layer.\n\nWhile the mask is chosen, only the mask changes, and the pixels of the layer stay as they are. Brushes, fills, filters, Adjust, and the Clone Stamp work on its shades of gray, Free Transform and the Move tool with a selection move what is on it, and Copy and Cut take it as a grayscale picture. The Magic Wand and the Eyedropper see the mask too, unless they sample all layers. Color Replacement, the Spot Healing Brush, and commands that only change color are not available.\n\nWhile the mask is chosen, Delete removes it if there is no selection, or hides the selected area if there is one. The mask of a group works the same way.',
        ],
      },
      {
        t: ['Обтравочная маска', 'Clipping mask'], k: 'Ctrl+Alt+G',
        d: [
          'Показывает слой только там, где непрозрачен слой под ним. Так внутрь букв или вырезанного предмета кладут текстуру, тень или цвет. Чтобы включить или снять её, нажмите Ctrl+Alt+G или кликните по слою правой кнопкой мыши и выберите «Создать / отменить обтравочную маску».\n\nК одному слою можно прикрепить сразу несколько. Выберете вы его или любой из прикреплённых, новый слой встанет над ними всеми. А если удалить слой, к которому прикреплены остальные, они открепятся и будут видны целиком.',
          'Shows a layer only where the layer under it isn\'t transparent. This is how you put a texture, a shadow, or a color inside letters or a cutout object. To turn it on or off, press Ctrl+Alt+G, or right-click the layer and choose Create / Release Clipping Mask.\n\nSeveral layers can be clipped to the same one. Whether you select that layer or one clipped to it, a new layer goes above them all. If you delete the layer the others are clipped to, they are released and shown whole.',
        ],
      },
      {
        t: ['Группы', 'Groups'], k: 'Ctrl+G, Ctrl+Shift+G',
        d: [
          'Группа — это папка со слоями. Её можно целиком скрыть, передвинуть, сделать прозрачнее или закрыть одной маской. Кнопка с папкой внизу панели собирает в группу выбранные слои, а если выбран один, создаёт пустую. Ctrl+G группирует выбранное, Ctrl+Shift+G разбирает группу.\n\nВ режиме наложения «Пропустить» слои группы смешиваются с нижними слоями так, будто папки нет.',
          'A group is a folder of layers. You can hide, move, or fade it as a whole, or cover it with one mask. The folder button at the bottom of the panel puts the selected layers into a group, or makes an empty one when a single layer is selected. Ctrl+G groups what is selected, and Ctrl+Shift+G takes a group apart.\n\nIn the Pass Through blend mode, the layers of a group blend with the layers below as if there were no folder.',
        ],
      },
      {
        t: ['Стиль слоя', 'Layer style'],
        d: [
          'Стиль добавляет слою эффекты: тень, свечение, обводку, тиснение, глянец, наложение цвета или градиента. Когда слой меняется, они сами подстраиваются под него. Чтобы открыть окно стиля, нажмите кнопку fx внизу панели или дважды кликните по значку fx в строке слоя.\n\nТеней, обводок и наложений может быть по нескольку: «+» в строке эффекта добавляет ещё один такой же. В градиенте клик под полосой добавляет точку цвета, а над ней — точку непрозрачности; любую точку можно перетащить на другое место. «Непрозрачность заливки» делает прозрачным сам слой, а его эффекты оставляет: так текст с заливкой 0 % и обводкой превращается в контурные буквы.\n\nКлик по значку fx показывает или скрывает список эффектов под слоем. «Глаз» в этом списке прячет один эффект, а в строке «Эффекты» — все сразу; второй клик возвращает их с прежними настройками. Крестик, который появляется в конце строки под курсором, удаляет эффект, а стрелка после слова «Эффекты» сворачивает список.\n\nЧтобы дать такой же стиль другим слоям, кликните по слою правой кнопкой мыши и выберите «Скопировать стиль слоя». Затем выберите нужные слои, можно и в другом документе, и нажмите «Вставить стиль слоя». Прежние эффекты и непрозрачность заливки заменятся, а режим наложения и непрозрачность слоя останутся.',
          'A style gives a layer effects: a shadow, a glow, a stroke, a bevel, satin, or an overlay of a color or gradient. When the layer changes, they adapt to it by themselves. To open the style window, click the fx button at the bottom of the panel or double-click the fx badge on the layer\'s row.\n\nThere can be several shadows, strokes, and overlays: the + on an effect\'s row adds another one like it. In a gradient, click below the strip to add a color stop, or above it to add an opacity stop; drag any stop to move it. Fill Opacity fades the layer itself but keeps its effects, so text with a 0% fill and a stroke becomes outlined letters.\n\nClick the fx badge to show or hide the list of effects under the layer. An eye in the list hides one effect, and the eye of the Effects row hides them all; click again to bring them back with their settings. The cross that appears at the end of a row when you point at it deletes the effect, and the arrow after the word Effects folds the list.\n\nTo give other layers the same style, right-click the layer and choose Copy Layer Style. Then select the layers you want, in another document too, and choose Paste Layer Style. Their old effects and fill opacity are replaced, while their blend mode and opacity stay.',
        ],
      },
      {
        t: ['Свободное трансформирование', 'Free transform'], k: 'Ctrl+T',
        d: [
          'Меняет размер слоя, поворачивает и искажает его. Вокруг слоя появляется рамка. Потяните за угол, чтобы изменить размер с сохранением пропорций, за сторону — чтобы растянуть, снаружи рамки — чтобы повернуть. Enter применяет изменения, Esc отменяет.\n\nПри изменении размера с Shift пропорции не сохраняются, а с Alt центр остаётся на месте. При повороте Shift держит шаг 15°. Кнопка «Сохранять пропорции» (цепочка между W и H на панели параметров) держит пропорции и тогда, когда вы тянете за сторону или вводите число. Shift вместе с Alt меняет размер от центра пропорционально, а при включённой кнопке, наоборот, свободно.\n\nКнопка «Искажение» позволяет двигать углы и стороны рамки по отдельности. Кнопка «Изменение перспективы» двигает угол вдоль стороны, а соседний угол идёт ему навстречу. Углы можно свести в одну точку и потянуть дальше, тогда изображение сложится. Повторное нажатие кнопки возвращает обычное изменение размера.\n\nТо же можно сделать без кнопок. С Ctrl угол или сторона двигаются отдельно, с Ctrl+Shift сторона сдвигается вдоль себя, с Ctrl+Alt противоположный угол или сторона идёт в обратную сторону, а с Ctrl+Alt+Shift угол меняет перспективу. Текстовый слой можно увеличить, растянуть, повернуть и наклонить (для этого потяните сторону с Ctrl), и он останется текстом. Искажение и перспектива доступны только после растрирования.\n\nКлик правой кнопкой мыши по холсту открывает меню с этими режимами и отражением. Если в меню «Просмотр» включена «Привязка», рамка прилипает к холсту, направляющим и другим слоям. Ctrl, нажатый во время перетаскивания, отключает её на время.',
          'Resizes, rotates, and distorts a layer. A box appears around it. Drag a corner to resize in proportion, a side to stretch, or outside the box to rotate. Press Enter to apply the changes or Esc to cancel.\n\nAs you resize, hold Shift to ignore the proportions or Alt to keep the center in place. As you rotate, Shift keeps to 15° steps. The Keep proportions button (the chain between W and H in the options bar) holds the proportions when you drag a side or type a number too. Shift and Alt together resize from the center in proportion, or freely when the button is on.\n\nThe Distort button lets you move the corners and sides of the box one by one. The Perspective button moves a corner along a side, and the next corner goes the opposite way. You can bring the corners together and keep dragging, and the image folds over. Click the button again to go back to resizing.\n\nYou can do the same without the buttons. With Ctrl, a corner or a side moves on its own; with Ctrl+Shift, a side slides along itself; with Ctrl+Alt, the opposite corner or side goes the other way; with Ctrl+Alt+Shift, a corner changes the perspective. You can resize, stretch, rotate, and skew a text layer (to skew it, drag a side with Ctrl), and it stays text. Distort and Perspective work on it only once it is rasterized.\n\nRight-click the canvas for a menu with these modes and the flips. With View → Snap on, the box sticks to the canvas, to guides, and to other layers. Pressing Ctrl during the drag turns that off for the moment.',
        ],
      },
      {
        t: ['Объединение и сведение', 'Merging and flattening'], k: 'Ctrl+E, Ctrl+Shift+E',
        d: [
          '«Объединить с предыдущим» сливает слой с тем, что лежит под ним. Когда выбрано несколько слоёв, на месте этой команды стоит «Объединить слои»: они сливаются в один на месте верхнего. «Объединить видимые» собирает в один слой всё, что не скрыто.\n\nЧтобы исходные слои остались, выберите «Свести видимые в новый слой» (Ctrl+Alt+Shift+E): над выбранным слоем появится их общая копия. «Выполнить сведение» превращает весь документ в один фоновый слой, и прозрачные места становятся белыми.',
          'Merge Down joins a layer with the one below it. With several layers selected, Merge Layers takes the place of this command and joins them into one where the topmost was. Merge Visible gathers everything that isn\'t hidden into one layer.\n\nTo keep the original layers, choose Stamp Visible (Ctrl+Alt+Shift+E): a merged copy of them appears above the selected layer. Flatten Image turns the whole document into a single background layer, and transparent areas become white.',
        ],
      },
      {
        t: ['Растрировать', 'Rasterize'],
        d: [
          'Превращает текстовый слой в обычный, чтобы можно было рисовать по буквам кистью или применять к ним фильтры. Править его как текст после этого уже нельзя.',
          'Turns a text layer into an ordinary one, so that you can paint over the letters or run filters on them. After that, it can no longer be edited as text.',
        ],
      },
    ],
  },
  {
    id: 'adjust', t: ['Коррекция', 'Adjustments'],
    intro: [
      'Команды коррекции находятся в меню «Изображение». Окно открывается рядом с холстом и сразу показывает результат на текущем слое, а если есть выделение, то только внутри него. Флажок «До / после» делит изображение линией, чтобы сравнить результат с исходным.\n\nМожно открыть сразу несколько окон коррекций и фильтров, тогда их действие складывается.',
      'The adjustments are in the Image menu. A window opens beside the canvas and shows the result right away on the current layer, or only inside the selection if there is one. Before / after splits the image with a line so you can compare the result with the original.\n\nYou can keep several adjustment and filter windows open at once, and their effects add up.',
    ],
    items: [
      {
        t: ['Коррекция', 'Adjust'], k: 'Ctrl+U',
        d: [
          'Главное окно для света и цвета. Начните с кнопки «Авто», а потом поправьте ползунки. Двойной клик по названию ползунка сбрасывает его.\n\nВ блоке «Свет» «Экспозиция» меняет количество света, как на фотоаппарате: +1 — это вдвое больше света, и самые светлые места могут стать совсем белыми. «Яркость» мягче: она сдвигает средние тона, а чёрное и белое оставляет на месте. «Светлые участки» и «Тени» возвращают детали в пересвеченных и слишком тёмных местах, а «Точка белого» и «Точка чёрного» задают, что на снимке считать белым и чёрным.\n\nВ блоке «Цвет» есть насыщенность, температура, оттенок и цветовой тон. «Сочность» тоже усиливает цвета, но меньше трогает уже яркие и оттенки кожи, а для самой кожи есть отдельный ползунок.\n\nБлок «Детали» отвечает за резкость, чёткость (местный контраст) и зернистость, блок «Виньетка» затемняет или осветляет края снимка. Лишний блок сворачивается кликом по заголовку, и окно это запоминает. Удачные настройки можно сохранить как пресет в списке на панели параметров.',
          'The main window for light and color. Start with the Auto button, then adjust the sliders. Double-click a slider\'s name to reset it.\n\nUnder Light, Exposure changes the amount of light the way a camera does: +1 is twice as much light, and the brightest areas can turn pure white. Brightness is gentler: it shifts the midtones and leaves black and white in place. Highlights and Shadows bring back detail in areas that are too bright or too dark, and Whites and Blacks set what counts as white and as black in the photo.\n\nUnder Color there are saturation, temperature, tint, and hue. Vibrance strengthens colors as well but touches already vivid ones and skin tones less, and skin has a slider of its own.\n\nDetail covers sharpness, clarity (local contrast), and grain, and Vignette darkens or lightens the edges of the photo. Click the title of a block you don\'t need to fold it, and the window remembers that. You can save settings you like as a preset in the list in the options bar.',
        ],
      },
      {
        t: ['Уровни', 'Levels'], k: 'Ctrl+L',
        d: [
          'Управляет яркостью по гистограмме, то есть графику, который показывает, сколько на снимке тёмного, среднего и светлого. Если снимок блёклый, подтяните крайние ползунки к краям гистограммы, и контраст вернётся. Средний ползунок делает светлее или темнее средние тона, а полоса «Выход» ограничивает самый тёмный и самый светлый тон.\n\nМенять можно всё изображение (RGB) или каждый цветовой канал отдельно.',
          'Controls brightness with a histogram, a graph that shows how much of the photo is dark, medium, and light. If a photo looks flat, pull the outer sliders to the edges of the histogram to bring the contrast back. The middle slider makes the midtones lighter or darker, and the Output strip limits the darkest and lightest tones.\n\nYou can change the whole image (RGB) or each color channel separately.',
        ],
      },
      {
        t: ['Кривые', 'Curves'], k: 'Ctrl+M',
        d: [
          'Точно настраивает яркость и контраст всего изображения или одного цветового канала. Кликните по линии, чтобы добавить точку, и потяните её вверх, чтобы сделать эти тона светлее, или вниз, чтобы сделать темнее. Лишнюю точку вытяните за край графика или удалите клавишей Delete.\n\nЧтобы усилить контраст, немного поднимите светлую часть линии и опустите тёмную: получится кривая в форме буквы S.',
          'Fine-tunes the brightness and contrast of the whole image or of one color channel. Click the line to add a point, then drag it up to make those tones lighter or down to make them darker. To remove a point, drag it off the graph or press Delete.\n\nTo add contrast, raise the light part of the line a little and lower the dark part, which gives a curve in the shape of an S.',
        ],
      },
      {
        t: ['HSL-микшер', 'HSL Mixer'],
        d: [
          'Меняет тон, насыщенность и яркость каждого из восьми цветов отдельно, от красного до пурпурного. Так можно сделать небо глубже или приглушить зелень, не трогая остальные цвета снимка.',
          'Changes the hue, saturation, and luminance of each of eight colors separately, from red to magenta. You can deepen a sky or tone down greenery without touching the other colors of the photo.',
        ],
      },
      {
        t: ['Тонирование', 'Toning'],
        d: [
          'Окрашивает светлые участки и тени в разные цвета, например тени в синий, а света в оранжевый. Для каждой части задаются цветовой тон и насыщенность, а «Баланс» сдвигает границу между ними.',
          'Tints highlights and shadows with different colors, for example blue shadows and orange highlights. Each part has its own hue and saturation, and Balance shifts the border between them.',
        ],
      },
      {
        t: ['Быстрые команды', 'Quick commands'], k: 'Ctrl+I, Ctrl+Shift+U',
        d: [
          'Ctrl+I сразу инвертирует цвета слоя, а Ctrl+Shift+U полностью его обесцвечивает. Окно при этом не открывается. Если нужно ослабить действие, выберите тот же эффект в меню «Фильтры»: там есть ползунок силы.',
          'Ctrl+I inverts the colors of the layer at once, and Ctrl+Shift+U removes its color completely. No window opens. For a weaker effect, choose the same one in the Filters menu, where it has a strength slider.',
        ],
      },
    ],
  },
  {
    id: 'filters', t: ['Фильтры', 'Filters'],
    intro: [
      'Все фильтры собраны в меню «Фильтры». Они сразу показывают результат на текущем слое или внутри выделения, а флажок «До / после» помогает сравнить его с исходным.\n\nВ окнах «Размытие по Гауссу», «Размытие в движении» и «Радиальное размытие» есть флажок «Сохранять прозрачность». С ним размытие не выходит за края того, что есть на слое.',
      'All filters are in the Filters menu. They show the result right away on the current layer or inside the selection, and Before / after helps you compare it with the original.\n\nThe Gaussian Blur, Motion Blur, and Radial Blur windows have a Preserve transparency option. With it on, the blur doesn\'t spread past the edges of what is on the layer.',
    ],
    items: [
      {
        t: ['Размытие по Гауссу', 'Gaussian Blur'],
        d: [
          'Равномерно размывает всё изображение. Чем больше радиус, тем сильнее размытие.',
          'Blurs the whole image evenly. The larger the radius, the stronger the blur.',
        ],
      },
      {
        t: ['Размытие в движении', 'Motion Blur'],
        d: [
          'Смазывает изображение вдоль одного направления, как при быстром движении. Угол задаёт направление, а расстояние — длину следа.',
          'Smears the image along one direction, as fast movement does. The angle sets the direction, and the distance sets the length of the streak.',
        ],
      },
      {
        t: ['Радиальное размытие', 'Radial Blur'],
        d: [
          'Размывает изображение от центра к краям («Наезд») или по кругу («Вращение»). Центр можно сдвинуть ползунками по X и Y.',
          'Blurs the image from the center outward (Zoom) or around it (Spin). You can move the center with the X and Y sliders.',
        ],
      },
      {
        t: ['Размытие по поверхности', 'Surface Blur'],
        d: [
          'Сглаживает ровные поверхности, например кожу или небо, и оставляет чёткими контуры. «Порог» решает, какой перепад яркости считать контуром.',
          'Smooths even surfaces, such as skin or sky, and keeps outlines sharp. Threshold decides how big a jump in brightness counts as an outline.',
        ],
      },
      {
        t: ['Размытие поля', 'Field Blur'],
        d: [
          'Размывает разные места снимка с разной силой. Кликните по изображению, чтобы поставить булавку, и поверните кольцо вокруг неё, чтобы задать размытие. Лишнюю булавку удаляет Delete. «Блики боке» превращают яркие огни в светлые пятна.\n\nEnter применяет фильтр, Esc отменяет.',
          'Blurs different parts of a photo by different amounts. Click the image to place a pin, and turn the ring around it to set the blur. Delete removes a pin you don\'t need. Bokeh highlights make bright lights glow.\n\nPress Enter to apply the filter or Esc to cancel.',
        ],
      },
      {
        t: ['Размытие диафрагмы', 'Iris Blur'],
        d: [
          'Оставляет резким овал и постепенно размывает всё вокруг него. Внутри пунктирной линии изображение остаётся резким, а у сплошной размыто полностью. Точки на сплошной линии меняют размер овала, точка на пунктирной — ширину перехода. Середину можно перетащить, а кольцо вокруг неё задаёт силу размытия.',
          'Keeps an oval sharp and gradually blurs everything around it. Inside the dashed line the image stays sharp, and at the solid one it is fully blurred. The points on the solid line resize the oval, and the point on the dashed line sets the width of the transition. Drag the middle to move it, and turn the ring around it to set the blur.',
        ],
      },
      {
        t: ['Наклон-смещение', 'Tilt-Shift'],
        d: [
          'Оставляет резкой полосу, а выше и ниже неё размывает, поэтому снимок становится похож на фото макета. Полоса между сплошными линиями резкая, к пунктирным размытие нарастает.\n\nПотяните точку на сплошной линии, чтобы изменить ширину полосы, на пунктирной — ширину перехода, а середину — чтобы передвинуть полосу. Боковая точка поворачивает её, а кольцо в середине задаёт силу размытия. Enter применяет фильтр.',
          'Keeps a band sharp and blurs above and below it, which makes a photo look like a picture of a miniature model. The band between the solid lines is sharp, and the blur grows toward the dashed ones.\n\nDrag a point on a solid line to change the width of the band, a point on a dashed line to change the width of the transition, or the middle to move the band. The side point turns it, and the ring in the middle sets the blur. Press Enter to apply the filter.',
        ],
      },
      {
        t: ['Контурная резкость', 'Unsharp Mask'],
        d: [
          'Делает снимок чётче, усиливая контраст вдоль контуров. «Эффект» задаёт силу, а «Радиус» — ширину этих контуров. Если вместе с ними стали заметнее шум или поры кожи, увеличьте «Порог».',
          'Makes a photo crisper by adding contrast along its outlines. Amount sets the strength, and Radius sets the width of those outlines. If noise or skin texture becomes more visible too, raise Threshold.',
        ],
      },
      {
        t: ['Цветовой контраст', 'High Pass'],
        d: [
          'Оставляет от изображения только мелкие детали на сером фоне. Им повышают резкость: сделайте дубликат слоя, примените к нему фильтр и выберите режим наложения «Перекрытие» или «Мягкий свет».',
          'Leaves only the fine detail of an image on a gray background. It is used for sharpening: duplicate the layer, run the filter on the copy, and set its blend mode to Overlay or Soft Light.',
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
          'Убирает цифровой шум и старается сохранить контуры. «Яркостный шум» отвечает за зерно, «Цветной шум» — за цветные пятна.',
          'Removes digital noise while trying to keep outlines. Luminance noise is for grain, and Color noise is for color blotches.',
        ],
      },
      {
        t: ['Добавить шум', 'Add Noise'],
        d: [
          'Добавляет зерно, цветное или одноцветное. Оно придаёт снимку вид плёнки и скрывает ступеньки в плавных переходах цвета.',
          'Adds grain, in color or in one tone. It gives a photo the look of film and hides steps in smooth color transitions.',
        ],
      },
      {
        t: ['Свечение', 'Glow'],
        d: [
          'Добавляет мягкое сияние вокруг самых светлых мест снимка. «Порог» решает, какие места считать светлыми, «Радиус» и «Эффект» задают ширину и силу сияния. «Тёплое свечение» окрашивает его в оранжевый тон, как на плёнке.',
          'Adds a soft glow around the brightest parts of a photo. Threshold decides which parts count as bright, and Radius and Amount set the width and strength of the glow. Warm glow gives it an orange tone, as on film.',
        ],
      },
      {
        t: ['Хроматическая аберрация', 'Chromatic Aberration'],
        d: [
          'Сдвигает цветовые каналы у краёв снимка. Положительные значения добавляют цветную кайму, как у старых объективов, а отрицательные помогают убрать такую кайму с настоящего фото.',
          'Shifts the color channels near the edges of a photo. Positive values add color fringes like those of old lenses, and negative values help remove such fringes from a real photo.',
        ],
      },
      {
        t: ['Тиснение', 'Emboss'],
        d: [
          'Превращает изображение в серый рельеф. Угол задаёт, откуда падает свет, а высота и сила — насколько рельеф заметен. С флажком «Сохранить цвета» остаются исходные цвета.',
          'Turns the image into a gray relief. The angle sets where the light comes from, and the height and amount set how strong the relief is. With Keep colors on, the original colors stay.',
        ],
      },
      {
        t: ['Выделение краёв', 'Find Edges'],
        d: [
          'Оставляет только контуры, и изображение становится похоже на рисунок линиями.',
          'Leaves only the outlines, so the image looks like a line drawing.',
        ],
      },
      {
        t: ['Пикселизация', 'Pixelate'],
        d: [
          'Разбивает изображение на цветные квадраты заданного размера. Так можно скрыть лицо или номер автомобиля: сначала выделите нужное место.',
          'Breaks the image into colored squares of the size you set. You can use it to hide a face or a license plate: select the spot first.',
        ],
      },
      {
        t: ['Полутоновый растр', 'Halftone'],
        d: [
          'Собирает изображение из точек, как в газетной печати. Можно задать размер точки и угол сетки и выбрать чёрно-белые или цветные точки.',
          'Builds the image from dots, as in newspaper print. You can set the dot size and the angle of the grid, and choose black-and-white or color dots.',
        ],
      },
      {
        t: ['Обесцвечивание, сепия и инверсия', 'Desaturate, Sepia, and Invert'],
        d: [
          '«Обесцвечивание» делает изображение чёрно-белым, «Сепия» придаёт ему коричневатый тон старых фотографий, а «Инверсия» превращает его в негатив. Ползунок «Эффект» позволяет сделать это не до конца.',
          'Desaturate makes the image black and white, Sepia gives it the brownish tone of old photos, and Invert turns it into a negative. With the Amount slider you can go only part of the way.',
        ],
      },
      {
        t: ['Постеризация и порог', 'Posterize and Threshold'],
        d: [
          '«Постеризация» оставляет в каждом цвете несколько уровней яркости, и изображение становится похоже на плакат. «Порог» делает всё, что светлее заданного уровня, белым, а остальное чёрным.',
          'Posterize leaves a few levels of brightness in each color, and the image starts to look like a poster. Threshold turns everything lighter than the level you set white, and the rest black.',
        ],
      },
      {
        t: ['Карта градиента', 'Gradient Map'],
        d: [
          'Раскрашивает изображение по яркости: тени получают один цвет градиента, света — другой. Выберите готовый градиент или два своих цвета.',
          'Colors the image by brightness: shadows take one color of a gradient, and highlights take the other. Choose a ready-made gradient or two colors of your own.',
        ],
      },
      {
        t: ['Цветовой LUT (.cube)', 'Color LUT (.cube)'],
        d: [
          'Применяет готовую цветокоррекцию из файла .cube: такие файлы делают для кино и для имитации плёнки. Ползунок «Эффект» задаёт её силу.',
          'Applies ready-made color grading from a .cube file; such files are made for film looks and for imitating film stock. The Amount slider sets its strength.',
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
          'Меняет размер всего изображения. Введите ширину или высоту либо задайте «Масштаб» в процентах. С флажком «Сохранять пропорции» вторая сторона изменится сама. Способ пересчёта пикселей выбирается в списке «Ресамплинг»; «Автоматически» сам подбирает его для уменьшения и увеличения.\n\nРазмер можно задать и в сантиметрах, если изображение нужно напечатать. Переключатель «Единицы» запоминается и действует ещё и в окне «Размер холста». Рядом с сантиметрами видно, сколько получится пикселей.\n\n«Разрешение» — это число пикселей на дюйм при печати, оно сохраняется в файле. Если размер показан в сантиметрах, при другом разрешении он останется, а пиксели пересчитаются: 15 × 10 см при 300 пикселях на дюйм — это 1772 × 1181 пиксель. Если размер показан в пикселях, они не изменятся, а другим станет размер отпечатка.',
          'Changes the size of the whole image. Type a width or a height, or set Scale in percent. With Constrain proportions on, the other side changes by itself. Resample is how the pixels are recalculated; Automatic picks the way that suits shrinking or enlarging.\n\nYou can also set the size in centimeters if you are going to print the image. The Units switch is remembered and applies to the Canvas Size window too. Next to centimeters you can see how many pixels they come to.\n\nResolution is the number of pixels per inch in print, and it is saved in the file. With the size shown in centimeters, another resolution keeps that size and recalculates the pixels: 15 × 10 cm at 300 pixels per inch is 1772 × 1181 pixels. With the size shown in pixels, they don\'t change, and the printed size does.',
        ],
      },
      {
        t: ['Размер холста', 'Canvas Size'], k: 'Ctrl+Alt+C',
        d: [
          'Добавляет поля вокруг изображения или обрезает его, а само изображение не растягивает. Введите ширину и высоту в пикселях или сантиметрах либо задайте «Масштаб» для обеих сторон сразу. Чтобы прибавить к стороне несколько пикселей, впишите в поле сумму, например «1072+200».\n\n«Расположение» — это место, где останется изображение: поля появятся с других сторон. «Цвет расширения» решает, чем их заполнить: оставить прозрачными или залить фоновым, белым или чёрным цветом. С флажком «Сохранять пропорции» вторая сторона меняется вместе с первой.',
          'Adds margins around the image or trims it, without stretching the image itself. Type the width and height in pixels or centimeters, or use Scale for both sides at once. To add a few pixels to a side, type a sum into its field, such as 1072+200.\n\nAnchor is the place where the image stays: the margins appear on the other sides. Extension color decides what fills them: transparency, the background color, white, or black. With Constrain proportions on, the other side changes along with the first.',
        ],
      },
      {
        t: ['Вращение изображения', 'Image Rotation'],
        d: [
          'Поворачивает весь документ на 90°, 180° или любой другой угол и отражает его по горизонтали или вертикали. Чтобы повернуть один слой, возьмите инструмент «Перемещение»: кнопки есть в его параметрах.',
          'Rotates the whole document by 90°, 180°, or any other angle, and flips it horizontally or vertically. To rotate a single layer, choose the Move tool: the buttons are in its options.',
        ],
      },
      {
        t: ['Кадрировать по выделению', 'Crop to Selection'],
        d: [
          'Обрезает весь документ по границам выделения. Если выделение не прямоугольное, берётся прямоугольник, в который оно помещается.',
          'Trims the whole document to the bounds of the selection. If the selection isn\'t rectangular, the rectangle it fits into is used.',
        ],
      },
      {
        t: ['Внешний канал', 'Apply Image'],
        d: [
          'Накладывает на текущий слой другой слой, всё изображение или один его канал: красный, зелёный, синий или прозрачность. Источником может быть и другой открытый документ того же размера.\n\nВыберите режим наложения и непрозрачность. Для «Сложения» и «Вычитания» можно задать ещё масштаб и сдвиг.',
          'Blends another layer, the whole image, or one of its channels (red, green, blue, or transparency) into the current layer. The source can also be another open document of the same size.\n\nChoose a blend mode and opacity. Add and Subtract also have a scale and an offset.',
        ],
      },
      {
        t: ['Цветовой профиль', 'Color Profile'],
        d: [
          'Показывает цветовой профиль документа и меняет его. Название профиля видно и в строке состояния.\n\n«Преобразовать в» переводит цвета в sRGB, Display P3 или Adobe RGB, и изображение выглядит по-прежнему. «Назначить без преобразования» не меняет значения пикселей, но читает их в другом пространстве, поэтому цвета на экране станут другими.\n\nЗдесь же есть «Индексированные цвета»: изображение сводится к палитре, в которой не больше 256 цветов. «Дизеринг» смягчает переходы между ними.',
          'Shows the color profile of the document and lets you change it. The name of the profile is in the status bar too.\n\nConvert to translates the colors into sRGB, Display P3, or Adobe RGB, and the image looks the same. Assign without converting keeps the pixel values but reads them in another space, so the colors on screen change.\n\nIndexed Colors is here as well: it reduces the image to a palette of no more than 256 colors. Dithering softens the transitions between them.',
        ],
      },
      {
        t: ['Показать метаданные', 'Show Metadata'],
        d: [
          'Открывает окно с данными о файле и съёмке: камера, объектив, выдержка, диафрагма, ISO, дата и координаты GPS. Окно можно не закрывать, пока вы работаете.',
          'Opens a window with details of the file and the shot: camera, lens, shutter speed, aperture, ISO, date, and GPS coordinates. You can leave it open while you work.',
        ],
      },
    ],
  },
  {
    id: 'ai', t: ['ИИ-функции', 'AI features'],
    intro: [
      'Эти команды работают двумя способами. Локальные модели запускаются прямо на вашем компьютере: они бесплатны, скачиваются один раз и дальше не требуют интернета. Облачные сервисы подключать необязательно: для них нужен ваш API-ключ, а каждая операция оплачивается с вашего счёта в сервисе. Способ выбирают в окне команды.\n\nКоманды «Увеличить разрешение», «Повысить качество», «Удалить фон» и «Выделить объект» находятся в меню «Изображение»; о последней рассказано в разделе «Выделение». Генеративная заливка и дорисовка при кадрировании работают только через облако, всё остальное можно сделать и на своём компьютере.',
      'These commands work in two ways. Local models run right on your computer: they are free, are downloaded once, and need no internet after that. Cloud services are optional: they need your own API key, and each operation is charged to your account with the service. You choose between the two in the command\'s window.\n\nUpscale, Enhance Quality, Remove Background, and Select Subject are in the Image menu; the last one is described in the Selection section. Generative Fill and extending with AI when cropping work only through the cloud; everything else can be done on your own computer too.',
    ],
    items: [
      {
        t: ['Увеличить разрешение (ИИ)', 'Upscale (AI)'],
        d: [
          'Увеличивает изображение в 2 или 4 раза и старается восстановить мелкие детали, которые при обычном увеличении размываются.\n\nНа вашем компьютере работают две модели. Real-ESRGAN (5 МБ) быстрая и подходит для большинства изображений. RealPLKSR лучше сохраняет естественную текстуру фотографий; для 2x и 4x у неё отдельные модели по 28 МБ. Обе увеличивают каждый слой по отдельности, а текст остаётся редактируемым.\n\nОблачный сервис получает изображение целиком, таким, каким вы его видите, и слои после этого сливаются в один. Recraft подходит для небольших изображений: до 2048 пикселей по длинной стороне при увеличении в 2 раза и до 1024 — в 4 раза. Bria принимает и большие: до 16 мегапикселей при увеличении в 2 раза и до 4 — в 4 раза. Для Topaz Labs модель подбирает сам PhotoPane: Low Resolution для небольших изображений, Standard для мягких, High Fidelity для резких и больших.',
          'Enlarges an image 2 or 4 times and tries to restore the fine detail that ordinary enlarging blurs.\n\nTwo models run on your computer. Real-ESRGAN (5 MB) is fast and suits most images. RealPLKSR is better at keeping the natural texture of photos; it has separate models for 2x and 4x, 28 MB each. Both upscale every layer separately, and text stays editable.\n\nA cloud service receives the whole image as you see it, and the layers are flattened into one afterward. Recraft suits small images: up to 2048 pixels on the long side at 2x and up to 1024 at 4x. Bria takes large ones too: up to 16 megapixels at 2x and up to 4 at 4x. For Topaz Labs, PhotoPane picks the model itself: Low Resolution for small images, Standard for soft ones, and High Fidelity for sharp and large ones.',
        ],
      },
      {
        t: ['Повысить качество (ИИ)', 'Enhance Quality (AI)'],
        d: [
          'Убирает шум и следы сжатия и делает детали чётче, а размер изображения не меняет. Работает с выбранным слоем, а если на холсте есть выделение, меняет только то, что внутри него.\n\nРезультат попадает в тот же слой. Если вам нужен исходник, сначала сделайте дубликат слоя. Прозрачность и маска слоя остаются прежними.\n\nСпособы здесь те же, что у «Увеличить разрешение»: слой увеличивается и уменьшается обратно. Поэтому облачные сервисы принимают снимки такого же размера, как при увеличении в 2 раза, а для локальных моделей размер не ограничен. Выбранный способ запоминается отдельно от увеличения разрешения.',
          'Removes noise and compression marks and makes details crisper without changing the image size. Works on the selected layer; when there is a selection on the canvas, only what is inside it changes.\n\nThe result goes into the same layer. If you need the original, duplicate the layer first. The transparency and the mask of the layer stay as they are.\n\nThe engines are the same as for Upscale: the layer is enlarged and scaled back. That is why the cloud services take images of the same size as when upscaling 2x, while the local models have no size limit. The engine you choose is remembered separately from Upscale.',
        ],
      },
      {
        t: ['Удалить фон (ИИ)', 'Remove Background (AI)'],
        d: [
          'Находит на слое главный объект и прячет фон маской. Пиксели фона не удаляются, поэтому край можно потом поправить кистью по маске. Если у слоя уже есть маска, новая её заменит, и окно об этом предупредит.\n\nНа вашем компьютере работают две модели. BiRefNet Lite (118 МБ) точнее выделяет волосы и мелкие детали, а IS-Net (84 МБ) легче и быстрее, особенно без видеокарты. Вместо них можно выбрать Recraft или Bria. Последний выбор запоминается, он общий с командой «Выделить объект».',
          'Finds the main subject on a layer and hides the background with a mask. The background pixels aren\'t deleted, so you can touch up the edge later with a brush on the mask. If the layer already has a mask, the new one replaces it, and the window tells you so.\n\nTwo models run on your computer. BiRefNet Lite (118 MB) is more accurate on hair and fine edges, and IS-Net (84 MB) is lighter and faster, especially without a graphics card. You can choose Recraft or Bria instead. Your last choice is remembered and shared with Select Subject.',
        ],
      },
      {
        t: ['Заливка с учётом содержимого', 'Content-Aware Fill'], k: 'Shift+F5',
        d: [
          'Закрывает выделенное место тем, что находится вокруг него. Так убирают лишние предметы и заполняют новые поля при кадрировании. Способ выбирается рядом с режимом «С учётом содержимого»: в окне «Выполнить заливку» или в параметрах «Кадрирования». Все три работают на вашем компьютере.\n\n«Классический алгоритм» достраивает место кусочками окружающего изображения и сохраняет его резкость. MI-GAN (28 МБ) — быстрая нейросеть, которая хорошо убирает небольшие предметы. LaMa (198 МБ) точнее продолжает линии и крупные формы, но работает медленнее.\n\nНейросети видят место в квадрате 512 × 512 пикселей, поэтому большая область получается у них мягче, чем снимок вокруг. Способ запоминается, он общий для заливки и кадрирования.',
          'Covers the selected area with what is around it. This is how you remove unwanted objects and fill the new space when cropping. Choose the method next to Content-Aware, in the Fill window or in the options of the Crop tool. All three work on your computer.\n\nThe classic algorithm rebuilds the area from pieces of the surrounding image and keeps it sharp. MI-GAN (28 MB) is a fast neural network, good at removing small objects. LaMa (198 MB) carries on lines and large shapes more faithfully, but runs slower.\n\nThe neural networks see the area in a 512 × 512 pixel square, so a large one comes out softer than the photo around it. Your choice is remembered and shared between Fill and Crop.',
        ],
      },
      {
        t: ['Генеративная заливка (ИИ)', 'Generative Fill (AI)'],
        d: [
          'Рисует в выделенной области то, что вы опишете словами. Выделите место с небольшим запасом, кликните внутри него правой кнопкой мыши и выберите «Генеративная заливка (ИИ)». Этот пункт есть в меню инструментов выделения и «Перемещения», а у кистей правый клик открывает их параметры. Напишите, что должно появиться, например «деревянная скамейка в тени», и выберите сервис: Recraft или Bria.\n\nРезультат ложится на отдельный слой с мягким краем, а остальные слои не меняются. Выделение остаётся на месте, поэтому можно попробовать и другое описание. Сначала отмените прежний результат (Ctrl+Z) или скройте его слой: иначе он уйдёт в сервис вместе с изображением и останется виден по краю нового. Прежде чем двигать или удалять результат, снимите выделение (Ctrl+D), иначе на старом месте останется его тонкий контур.\n\nВ сервис уходит выделенная область и часть изображения вокруг неё, такими, какими вы их видите на холсте. Если нужно только убрать лишний предмет, облако не понадобится: для этого есть заливка «С учётом содержимого».',
          'Draws what you describe in words inside the selected area. Select the spot with a little room to spare, right-click inside it, and choose Generative Fill (AI). The item is in the menu of the selection tools and the Move tool; with a brush, a right click opens the brush options. Write what should appear, for example "a wooden bench in the shade", and choose a service: Recraft or Bria.\n\nThe result goes on a layer of its own with a soft edge, and the other layers don\'t change. The selection stays where it is, so you can try another description. Undo the previous result (Ctrl+Z) or hide its layer first; otherwise it is sent to the service with the image and shows along the edge of the new one. Before you move or delete the result, deselect (Ctrl+D); otherwise a thin outline of it stays behind.\n\nThe service receives the selected area and the part of the image around it, as you see them on the canvas. If you only need to remove an object, you don\'t need the cloud: use Content-Aware Fill instead.',
        ],
      },
      {
        t: ['Дорисовка при кадрировании', 'Extending with AI when cropping'],
        d: [
          'Продолжает снимок за его края. Вытяните рамку «Кадрирования» за край холста и выберите в списке «Расширение» вариант «Дорисовать через ИИ». Когда вы примените кадрирование, PhotoPane спросит, что должно появиться на новом месте и какому сервису это поручить: Recraft или Bria. Описание необязательно: без него ИИ продолжит то, что есть на снимке.\n\nНовая область появится на отдельном слое поверх изображения, а сам снимок останется точно таким, как был. Вдоль края снимка этот слой повторяет узкую полоску изображения, чтобы на стыке не появлялась линия. Если потом вы сдвинете надпись, которая стояла у самого края, сотрите её остаток «Ластиком» на слое «Дорисовка ИИ». В сервис уходит та часть снимка, которая попала в рамку, в том числе то, что сейчас не видно за краем холста и при кадрировании вернётся. Если такое есть, окно об этом скажет. Очень большой снимок отправляется уменьшенным, поэтому новая область может выйти мягче, чем он сам.\n\nБез ключа или интернета выберите вариант «С учётом содержимого»: он работает на вашем компьютере.',
          'Continues a photo beyond its edges. Pull the frame of the Crop tool past the edge of the canvas and choose Extend with AI in the Extend list. When you apply the crop, PhotoPane asks what should appear in the new area and which service should draw it, Recraft or Bria. The description is optional: without one, the AI continues what is in the photo.\n\nThe new area goes on a layer of its own above your image, and the photo itself stays exactly as it was. Along the edge of the photo, this layer repeats a narrow strip of the image so that no line appears at the join. If you later move a caption that stood right at the edge, erase what is left of it with the Eraser on the AI extension layer. The service receives the part of the photo inside the frame, including anything beyond the edge of the canvas that you can\'t see now and the crop brings back. The window tells you when there is something like that. A very large photo is sent reduced, so the new area may come out softer than the photo itself.\n\nWithout a key or the internet, choose Content-aware instead: it works on your computer.',
        ],
      },
      {
        t: ['Локальные модели', 'Local models'],
        d: [
          'Когда команде нужна модель, которой у вас ещё нет, PhotoPane говорит, сколько она занимает, и спрашивает, скачать ли её. Модели загружаются с сайта Hugging Face, а ваши изображения при этом никуда не отправляются.\n\nВ «Редактирование → Настройки», в группе «ИИ», видно, какие модели уже скачаны и сколько места они занимают. Там же можно скачать модель заранее или удалить ненужную.\n\nМодели работают на видеокарте, если это возможно на вашем компьютере и в настройках включено «Аппаратное ускорение», а иначе на процессоре, заметно медленнее. Модель, которой не пользовались несколько минут, освобождает память, а при следующем запуске загружается с диска.',
          'When a command needs a model you don\'t have yet, PhotoPane tells you how large it is and asks whether to download it. Models come from the Hugging Face website, and your images aren\'t sent anywhere.\n\nEdit → Settings, under AI, shows which models are downloaded and how much space they take. You can also download a model ahead of time there or delete one you don\'t need.\n\nModels run on the graphics card if your computer allows it and Hardware acceleration is on in Settings; otherwise they run on the processor, which is much slower. A model that hasn\'t been used for a few minutes frees the memory and is loaded from the disk the next time.',
        ],
      },
      {
        t: ['Облачные сервисы и ключи', 'Cloud services and keys'],
        d: [
          'PhotoPane работает с тремя сервисами. Recraft и Bria подходят для всех облачных команд, а Topaz Labs — только для увеличения разрешения и повышения качества и только в программе для компьютера. Описания Recraft понимает и на русском, а Bria только на английском.\n\nЧтобы подключить сервис, зарегистрируйтесь на его сайте и создайте там API-ключ, то есть длинный пароль для программ. Вставьте его в «Редактирование → Настройки», в группе «ИИ». У Recraft и Bria под полем указан адрес страницы, где создают ключ. Если запустить облачную команду без ключа, PhotoPane сам откроет это место настроек.\n\nКлючи хранятся только на вашем компьютере.',
          'PhotoPane works with three services. Recraft and Bria can do every cloud command; Topaz Labs can only upscale and enhance quality, and only in the desktop app. Recraft understands descriptions in many languages, Bria in English only.\n\nTo connect a service, sign up on its website and create an API key there, which is a long password for programs. Paste it in Edit → Settings, under AI. For Recraft and Bria, the address of the page where keys are made is below the field. If you run a cloud command without a key, PhotoPane opens this part of Settings for you.\n\nThe keys are stored only on your computer.',
        ],
      },
      {
        t: ['Что отправляется в облако', 'What is sent to the cloud'],
        d: [
          'Изображение уходит в сервис, только когда вы сами запускаете облачную команду, и её окно говорит, что именно отправится.\n\n«Повысить качество», «Удалить фон» и «Выделить объект» отправляют выбранные слои, каждый отдельным запросом с отдельной оплатой. Скрытые слои не отправляются. А то, что закрыто другими слоями, уходит вместе со своим слоем, хотя на холсте этого не видно. Если на холсте есть выделение, «Повысить качество» и «Выделить объект» отправляют только выделенную часть. «Удалить фон», а без выделения и «Повысить качество» отправляют видимый слой целиком, вместе с тем, что скрыто маской или вышло за край холста. Если в слое есть то, чего не видно, окно об этом предупредит. «Дорисовать через ИИ» отправляет часть снимка внутри рамки «Кадрирования», вместе с тем, что не видно за краем холста и вернётся в кадр. «Пакетная обработка» отправляет каждое изображение целиком.\n\nЕсли часть слоёв обработать не удалось, готовые результаты применяются сразу, а окно предлагает повторить для остальных. Второй раз платить за готовые не придётся.\n\nBria хранит готовые изображения по временному адресу до 3 дней и ставит на них невидимую метку о том, что они сделаны в Bria. А Recraft с каждым запросом получает просьбу ничего не сохранять.',
          'An image goes to a service only when you run a cloud command yourself, and the command\'s window says exactly what will be sent.\n\nEnhance Quality, Remove Background, and Select Subject send the selected layers, each in a request of its own that is charged separately. Hidden layers are not sent. What other layers cover is sent with its layer, though you don\'t see it on the canvas. When there is a selection, Enhance Quality and Select Subject send only the selected part. Remove Background and, with no selection, Enhance Quality send a visible layer whole, including what a mask hides or what lies beyond the edge of the canvas. The window tells you when a layer has parts you don\'t see. Extend with AI sends the part of the photo inside the crop frame, including what is hidden beyond the edge of the canvas and comes back into the frame. Batch Processing sends every image whole.\n\nIf some of the layers fail, the finished results are applied right away, and the window offers to try again with the rest. You don\'t pay twice for the finished ones.\n\nBria keeps the finished images at a temporary address for up to 3 days and puts an invisible mark on them that says they were made by Bria. With every request, PhotoPane asks Recraft not to keep anything.',
        ],
      },
      {
        t: ['Цены, остаток и расход', 'Prices, balance, and spending'],
        d: [
          'Цена облачной команды видна в её окне до запуска, а рядом с ней — остаток на счёте. Когда операция закончится, PhotoPane скажет, сколько она стоила. Recraft считает в единицах (1000 единиц — это 1 доллар), Bria в долларах, Topaz Labs в кредитах. Bria показывает остаток на счёте только на своём сайте.\n\n«Пакетная обработка» показывает цену за один файл. Если она зависит от размера, окно называет наименьшую, а для Topaz Labs говорит только, что цена заранее неизвестна.\n\nВ настройках, в группе «ИИ», остаток виден под ключом; заодно это подтверждает, что ключ рабочий. Ниже PhotoPane считает, сколько потратил он сам за 7 дней, 30 дней или всё время. Траты других программ с тем же ключом сюда не входят. Для Bria это сумма по прайсу: какие операции были бесплатными, она не сообщает.\n\nЕсли нажать «Отмена», когда изображение уже отправлено, сервис всё равно закончит работу и возьмёт за неё деньги.',
          'The price of a cloud command is in its window before you run it, with your account balance next to it. When the operation is done, PhotoPane tells you what it cost. Recraft counts in units (1,000 units are 1 dollar), Bria in dollars, and Topaz Labs in credits. Bria shows your balance only on its own website.\n\nBatch Processing shows the price of one file. If it depends on the size, the window gives the lowest one; for Topaz Labs it only says that the price isn\'t known beforehand.\n\nIn Settings, under AI, the balance is shown below the key, which also confirms that the key works. Below that, PhotoPane counts what it has spent itself over the last 7 days, 30 days, or all time. What other apps spend with the same key isn\'t included. For Bria this is a sum of list prices, as Bria doesn\'t tell which operations were free.\n\nIf you click Cancel when the image has already been sent, the service still finishes the work and charges for it.',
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
          'Добавляет изображение из файла в открытый документ новым слоем. То же получится, если перетащить файлы на холст: каждый станет отдельным слоем. Файлы, которые отпустили на панели вкладок, открываются как новые документы.',
          'Adds an image from a file to the open document as a new layer. Dragging files onto the canvas does the same: each one becomes a layer of its own. Files dropped on the tab bar open as new documents.',
        ],
      },
      {
        t: ['Пакетная обработка', 'Batch processing'],
        d: [
          'Делает одно и то же сразу со многими изображениями. Откройте «Файл → Пакетная обработка», выберите папку или отдельные файлы и отметьте, что с ними сделать. Папки внутри выбранной не обрабатываются.\n\nДействия выполняются сверху вниз. Сначала ИИ повышает качество или увеличивает разрешение, потом удаляет фон. Затем длинная сторона уменьшается до заданного размера, а снимки поменьше можно до него увеличить. В конце применяется «Авто» или ваш пресет коррекции.\n\nГотовые файлы складываются в отдельную папку или заменяют исходные, и отменить замену нельзя. Удалённый фон остаётся прозрачным в PNG и WebP, а в JPEG становится белым. Данные о съёмке сохраняются только в JPEG. Если какие-то файлы обработать не удалось, в конце появится их список.\n\nЛокальные модели скачиваются до первого файла, а облачные сервисы берут плату за каждый файл. Пакетная обработка работает в программе для компьютера, в Chrome и Edge. Safari и Firefox не дают доступа к папкам, поэтому в них её нет.',
          'Does the same thing to many images at once. Choose File → Batch Processing, pick a folder or separate files, and check what to do with them. Folders inside the one you pick aren\'t processed.\n\nThe actions run from top to bottom. First, AI enhances the quality or upscales, then it removes the background. Next, the long side is reduced to the size you set, and smaller images can be enlarged to it. Auto or your own adjustment preset is applied last.\n\nThe results go into a separate folder or replace the originals, which can\'t be undone. A removed background stays transparent in PNG and WebP and turns white in JPEG. Details of the shot are kept only in JPEG. If some files couldn\'t be processed, they are listed at the end.\n\nLocal models are downloaded before the first file, and cloud services charge for every file. Batch processing works in the desktop app, in Chrome, and in Edge. Safari and Firefox give no access to folders, so it isn\'t available there.',
        ],
      },
      {
        t: ['Печать', 'Print'], k: 'Ctrl+P',
        d: [
          'Печатает текущий документ через окно печати вашей системы. Размер отпечатка зависит от разрешения (Изображение → Размер изображения). Если изображение не помещается на лист, PhotoPane уменьшит его.',
          'Prints the current document through your system\'s print window. The printed size depends on the resolution (Image → Image Size). If the image doesn\'t fit the paper, PhotoPane makes it smaller.',
        ],
      },
      {
        t: ['Открывать файлы PSD в PhotoPane', 'Open PSD files in PhotoPane'],
        d: [
          'Назначает PhotoPane программой для файлов PSD, чтобы они открывались в ней двойным кликом. Если Windows оставит прежнюю программу, PhotoPane подскажет, что сделать.\n\nКнопка есть в программе для Windows: «Редактирование → Настройки», группа «Основные». В портативной версии её нет.',
          'Makes PhotoPane the app for PSD files, so that they open in it when you double-click them. If Windows keeps the previous app, PhotoPane tells you what to do.\n\nThe button is in the Windows app: Edit → Settings, General. The portable version doesn\'t have it.',
        ],
      },
    ],
  },
];
