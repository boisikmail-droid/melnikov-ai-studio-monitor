// Small isolated module contracts. Expected behavior is independent of the model's formatting.
export const cases = [
  {
    key: 'receipt',
    title: 'Чек заказа: функция и её использование',
    fixtures: { 'receipt.mjs': 'export function receipt(price, qty) { return price + qty; }\n' },
    targets: ['price.mjs', 'receipt.mjs'],
    assignments: [
      'Создай price.mjs и экспортируй lineTotal(price, qty): результат price * qty.',
      "Обнови receipt.mjs: импортируй lineTotal из './price.mjs' и делегируй ему receipt(price, qty), сохранив экспорт.",
    ],
    edges: { 'receipt.mjs': ['price.mjs'] },
    prompt:
      "Два зависимых этапа. (1) Создай price.mjs с экспортом функции lineTotal(price, qty), возвращающей произведение цены и количества. (2) В существующем receipt.mjs импортируй lineTotal из './price.mjs'; экспортируемая receipt(price, qty) должна делегировать вычисление ей. Сохрани имена и параметры. Больше ничего не меняй. План: ровно два записывающих шага, каждый начни с «Файл: <путь>» и задай зависимость второго от первого.",
    test: "import {lineTotal} from './price.mjs'; import {receipt} from './receipt.mjs'; eq([lineTotal(7,3),receipt(7,3),receipt(1.5,4),receipt(10,0)],[21,21,6,0]);",
  },
  {
    key: 'pagination',
    title: 'Пагинация: вынести настройку и подключить её',
    fixtures: {
      'page.mjs': 'export function page(items, offset = 0) { return items.slice(offset, offset + 2); }\n',
    },
    targets: ['settings.mjs', 'page.mjs'],
    assignments: [
      'Создай settings.mjs, экспорт PAGE_SIZE = 3.',
      "Обнови page.mjs: импортируй PAGE_SIZE из './settings.mjs', замени хардкод 2, сохрани экспорт и offset = 0.",
    ],
    edges: { 'page.mjs': ['settings.mjs'] },
    prompt:
      "Два зависимых этапа. (1) Создай settings.mjs с экспортируемой константой PAGE_SIZE = 3. (2) В существующем page.mjs импортируй PAGE_SIZE из './settings.mjs' и используй вместо жёстко заданного размера страницы 2. Сохрани offset по умолчанию 0, массив не меняется. Остальные файлы не трогай. План: ровно два записывающих шага, каждый начни с «Файл: <путь>»; второй зависит от первого.",
    test: "import {PAGE_SIZE} from './settings.mjs'; import {page} from './page.mjs'; const input=[1,2,3,4,5]; eq(PAGE_SIZE,3); eq([page(input),page(input,2),page([9],5)],[[1,2,3],[3,4,5],[]]); eq(input,[1,2,3,4,5]);",
  },
  {
    key: 'contacts',
    title: 'Контакты: нормализация, уникальность и сводка',
    fixtures: {
      'normalize.mjs': "export function normalizePhone(value) { return value.replaceAll(' ', ''); }\n",
    },
    targets: ['normalize.mjs', 'contacts.mjs', 'report.mjs'],
    assignments: [
      'В normalize.mjs исправь normalizePhone(value): для строк оставляет только цифры 0–9.',
      "Создай contacts.mjs с экспортом uniquePhones(list), импортируй normalizePhone из './normalize.mjs', удали пустые строки и дубли, сохрани порядок.",
      "Создай report.mjs с экспортом contactSummary(list), импортируй uniquePhones из './contacts.mjs', возвращай {count: количество уникальных номеров, phones: массив}.",
    ],
    edges: { 'contacts.mjs': ['normalize.mjs'], 'report.mjs': ['contacts.mjs'] },
    prompt:
      "Три строго зависимых этапа. (1) В существующем normalize.mjs исправь normalizePhone(value): для строк оставляет только цифры 0–9. (2) Создай contacts.mjs с экспортом uniquePhones(list), импортируй normalizePhone из './normalize.mjs', нормализуй номера, удали пустые строки и дубли, сохрани порядок первого появления. (3) Создай report.mjs с экспортом contactSummary(list), импортируй uniquePhones из './contacts.mjs' и возвращай объект {count: количество уникальных номеров, phones: массив}. Никаких других файлов. План: ровно три записывающих шага, каждый начни с «Файл: <путь>»; второй зависит от первого, третий от второго.",
    test: "import {normalizePhone} from './normalize.mjs'; import {uniquePhones} from './contacts.mjs'; import {contactSummary} from './report.mjs'; const list=['+7 (123) 456-78-90','71234567890','abc','  ','8-111','8-111']; eq(normalizePhone('x-12'),'12'); eq(uniquePhones(list),['71234567890','8111']); eq(uniquePhones([]),[]); eq(contactSummary(list),{count:2,phones:['71234567890','8111']}); eq(contactSummary([]),{count:0,phones:[]}); eq(list,['+7 (123) 456-78-90','71234567890','abc','  ','8-111','8-111']);",
  },
]
