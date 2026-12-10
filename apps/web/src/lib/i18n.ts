/**
 * Interface language. Administrators use English; Morning/Night shift (CASHIER) accounts use
 * Egyptian Arabic, right-to-left. The language follows the signed-in account's role, so it is
 * restored on refresh together with the session. English text is the translation key.
 */
export type Locale = 'en' | 'ar';

const STORAGE_KEY = 'christo-cafe-locale';
let current: Locale = readStoredLocale();

function readStoredLocale(): Locale {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(STORAGE_KEY) === 'ar' ? 'ar' : 'en';
  } catch {
    return 'en';
  }
}

export function localeForRole(role: string | undefined | null): Locale {
  return role === 'CASHIER' ? 'ar' : 'en';
}

export function getLocale(): Locale {
  return current;
}

/** Applies a locale to the document (lang + dir) and remembers it for the next page load. */
export function applyLocale(locale: Locale): void {
  current = locale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale === 'ar' ? 'ar-EG' : 'en';
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // Storage can be unavailable (private mode); the role still decides on the next sign-in.
  }
}

/** Translates English UI text for the current locale. `{name}` placeholders are filled from vars. */
export function t(text: string, vars?: Record<string, string | number>): string {
  const template = current === 'ar' ? (AR[text] ?? text) : text;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars ? String(vars[key]) : match));
}

/**
 * Server and sync messages arrive in English. Known messages are translated; anything else is
 * shown with an Arabic lead-in so a cashier still understands that something went wrong.
 */
export function tError(message: string | null | undefined): string {
  if (!message) return t('Something went wrong. Please try again.');
  if (current !== 'ar') return message;
  if (AR[message]) return AR[message]!;
  for (const [pattern, arabic] of AR_PATTERNS) {
    if (pattern.test(message)) return arabic;
  }
  return `حصلت مشكلة: ${message}`;
}

export function hasTranslation(text: string): boolean {
  return Object.prototype.hasOwnProperty.call(AR, text);
}

const AR_PATTERNS: Array<[RegExp, string]> = [
  [/price for .* changed while the device was offline/i, 'سعر منتج اتغير والجهاز كان أوفلاين. راجع السلة وحاول تاني.'],
  [/product in this sale is no longer available/i, 'منتج في الطلب ده مبقاش متاح.'],
  [/option for .* is no longer available/i, 'اختيار لمنتج في الطلب مبقاش متاح.'],
  [/price for .* has not been configured/i, 'منتج في الطلب مالوش سعر لسه.'],
  [/Returns are no longer recorded/i, 'المرتجعات اتلغت من النظام، والمرتجع ده متسجلش.'],
  [/currently open shift/i, 'البيع لازم يكون على ورديتك المفتوحة.'],
  [/Another shift is active/i, 'فيه وردية تانية مفتوحة. لازم تتقفل الأول قبل ما تفتح وردية جديدة.'],
  [/only close your own shift/i, 'تقدر تقفل ورديتك انت بس.'],
  [/Too many sign-in attempts/i, 'محاولات دخول كتير. استنى شوية وحاول تاني.'],
  [/Invalid username or password|Incorrect username or password/i, 'اسم المستخدم أو كلمة السر غلط.'],
  [/network|fetch|server is not responding|Could not reach/i, 'السيرفر مش بيرد. البيانات هتتحفظ على الجهاز وتتبعت لما يرجع.'],
];

const AR: Record<string, string> = {
  // ---------------------------------------------------------------- navigation & shell
  'Overview': 'الرئيسية',
  'Dashboard': 'الرئيسية',
  'Point of sale': 'نقطة البيع',
  'POS': 'نقطة البيع',
  'Sales history': 'سجل المبيعات',
  'Shift history': 'سجل الورديات',
  'Workspace': 'القائمة',
  'Operations': 'إدارة الكافيه',
  'Local server': 'السيرفر المحلي',
  'Connected': 'متصل',
  'Not responding': 'مش بيرد',
  'Server not responding': 'السيرفر مش بيرد',
  'Syncing': 'بيزامن',
  'Synchronizing saved records…': 'بيبعت البيانات المحفوظة…',
  '{count} records waiting': '{count} عملية مستنية تتبعت',
  '1 record waiting': 'عملية واحدة مستنية تتبعت',
  '0 records waiting': 'مفيش عمليات مستنية',
  'Sync now': 'ابعت دلوقتي',
  'Retry': 'حاول تاني',
  'Sign out': 'تسجيل خروج',
  'Administrator': 'مدير',
  'Cashier': 'كاشير',
  'Offline sign-in': 'دخول بدون سيرفر',
  'No active shift': 'مفيش وردية مفتوحة',
  'Active shift': 'وردية مفتوحة',
  'Shift #{number}': 'وردية رقم {number}',
  'Another cashier is active': 'فيه كاشير تاني شغال',
  'Your shift is closed. Log out before leaving this register or handing it to another cashier.': 'ورديتك اتقفلت. اعمل تسجيل خروج قبل ما تسيب الكاشير أو تسلمه لزميلك.',
  'CHRISTO CAFE · EGP': 'كريستو كافيه · جنيه مصري',
  'Loading CHRISTO CAFE…': 'جاري تحميل كريستو كافيه…',
  'Administrator access': 'للمدير بس',
  'This area is restricted': 'الصفحة دي مقفولة',
  'Your cashier account does not have permission to view this page.': 'حساب الكاشير مالوش صلاحية يشوف الصفحة دي.',
  'Morning Shift': 'الوردية الصباحية',
  'Night Shift': 'الوردية المسائية',
  'Morning': 'صباحي',
  'Night': 'مسائي',
  'Current Shift': 'الوردية الحالية',
  'Current shift': 'الوردية الحالية',

  // ---------------------------------------------------------------- generic actions & states
  'Save': 'حفظ',
  'Cancel': 'إلغاء',
  'Confirm': 'تأكيد',
  'Close': 'إغلاق',
  'Back': 'رجوع',
  'Search': 'بحث',
  'Filter': 'فلترة',
  'Clear filters': 'مسح الفلاتر',
  'All': 'الكل',
  'Loading…': 'جاري التحميل…',
  'Loading': 'جاري التحميل',
  'Previous': 'السابق',
  'Next': 'التالي',
  'Page {page} of {pages}': 'صفحة {page} من {pages}',
  '{count} results': '{count} نتيجة',
  'Something went wrong. Please try again.': 'حصلت مشكلة. حاول تاني.',
  'Synced': 'اتبعت',
  'Pending': 'مستني',
  'Needs attention': 'محتاج مراجعة',
  'pending': 'مستني',
  'Details': 'التفاصيل',
  'View': 'عرض',
  'Print': 'طباعة',
  'Total': 'الإجمالي',
  'Yes': 'أيوه',
  'No': 'لأ',
  'Optional': 'اختياري',
  'Date': 'التاريخ',
  'Time': 'الوقت',
  'From': 'من',
  'To': 'إلى',

  // ---------------------------------------------------------------- staff overview
  'Good morning, {name}': 'صباح الخير يا {name}',
  'Good afternoon, {name}': 'مساء الخير يا {name}',
  'Good evening, {name}': 'مساء النور يا {name}',
  'Your shift at a glance. Sales are saved on this device first and sent to the server automatically.': 'ملخص ورديتك. المبيعات بتتحفظ على الجهاز الأول وبتتبعت للسيرفر لوحدها.',
  'Sales this shift': 'مبيعات الوردية',
  'Orders this shift': 'طلبات الوردية',
  'Average order': 'متوسط الطلب',
  'Top items this shift': 'أكتر الأصناف مبيعاً في الوردية',
  'No sales yet in this shift.': 'لسه مفيش مبيعات في الوردية دي.',
  'Open a shift from the Point of Sale to start selling.': 'افتح وردية من نقطة البيع علشان تبدأ تبيع.',
  'Go to Point of Sale': 'روح لنقطة البيع',
  'Opened at {time}': 'اتفتحت الساعة {time}',
  'Includes {count} sale(s) waiting to be sent to the server.': 'فيها {count} عملية بيع مستنية تتبعت للسيرفر.',
  'Showing figures saved on this device. They will update when the server responds.': 'الأرقام دي من الجهاز. هتتحدث لما السيرفر يرد.',
  'sold': 'اتباع',

  // ---------------------------------------------------------------- POS
  'Search products': 'دوّر على منتج',
  'Search by name or code': 'دوّر بالاسم أو الكود',
  'All products': 'كل المنتجات',
  'No products match': 'مفيش منتجات بالاسم ده',
  'Try another name or category.': 'جرب اسم أو قسم تاني.',
  'Price not set': 'مالوش سعر',
  'Choose an option': 'اختار نوع',
  'Current order': 'الطلب الحالي',
  'Cart': 'السلة',
  'The cart is empty': 'السلة فاضية',
  'Tap a product to add it to the order.': 'دوس على أي منتج علشان تضيفه للطلب.',
  'Remove': 'شيل',
  'Clear cart': 'فضّي السلة',
  'Increase quantity': 'زوّد الكمية',
  'Decrease quantity': 'قلل الكمية',
  'Items': 'الأصناف',
  'items': 'صنف',
  'Order type': 'نوع الطلب',
  'Dine in': 'صالة',
  'Takeaway': 'تيك أواي',
  'Payment method': 'طريقة الدفع',
  'Payment': 'الدفع',
  'Cash': 'نقدي',
  'InstaPay': 'إنستاباي',
  'Not recorded': 'مش متسجل',
  'Choose payment': 'اختار طريقة الدفع',
  'Customer name or table': 'اسم العميل أو الترابيزة',
  'Customer / table (optional)': 'العميل / الترابيزة (اختياري)',
  'Subtotal': 'الإجمالي الفرعي',
  'Checkout': 'إتمام البيع',
  'Complete sale': 'إتمام البيع',
  'Saving…': 'جاري الحفظ…',
  'Choose a payment method before completing the sale.': 'اختار طريقة الدفع قبل ما تكمّل البيع.',
  'Open shift': 'فتح الوردية',
  'Open Shift': 'فتح الوردية',
  'Close shift': 'إغلاق الوردية',
  'Close Shift': 'إغلاق الوردية',
  'Open a shift to start selling': 'افتح وردية علشان تبدأ البيع',
  'Sales are recorded against your open shift.': 'المبيعات بتتسجل على ورديتك المفتوحة.',
  'Opening a shift…': 'جاري فتح الوردية…',
  'Closing the shift…': 'جاري قفل الوردية…',
  'Another cashier has an open shift. It must be closed before you can sell.': 'فيه كاشير تاني فاتح وردية. لازم تتقفل الأول علشان تقدر تبيع.',
  'Close this shift? You will not be able to add sales to it afterwards.': 'تقفل الوردية؟ مش هتقدر تضيف عليها مبيعات بعد كده.',
  'Sale saved': 'البيع اتسجل',
  'Saved on this device. It will be sent when the server responds.': 'اتحفظ على الجهاز، وهيتبعت لما السيرفر يرد.',
  'Working offline': 'شغال من غير سيرفر',
  'The local server is not responding. Sales are saved on this device and sent automatically.': 'السيرفر المحلي مش بيرد. المبيعات بتتحفظ على الجهاز وبتتبعت لوحدها.',
  'Could not load products': 'مقدرناش نحمّل المنتجات',
  'Show receipt': 'عرض الإيصال',
  'Last sale': 'آخر عملية بيع',
  'Options for {name}': 'أنواع {name}',
  'Base price': 'السعر الأساسي',
  'Add': 'أضف',
  'Quantity': 'الكمية',
  'Price': 'السعر',
  'Products': 'المنتجات',
  'Category': 'القسم',
  'Categories': 'الأقسام',
  'Uncategorized': 'من غير قسم',
  'Orders': 'الطلبات',
  'Sales': 'المبيعات',

  // ---------------------------------------------------------------- shift dialogs
  'Start a new shift?': 'تبدأ وردية جديدة؟',
  'Start shift': 'ابدأ الوردية',
  'Opening cash (EGP)': 'النقدية في الدرج أول الوردية (جنيه)',
  'Count the cash in the drawer before you start.': 'عِد الفلوس اللي في الدرج قبل ما تبدأ.',
  'Note (optional)': 'ملاحظة (اختياري)',
  'Shift closed': 'الوردية اتقفلت',
  'Log out now': 'اخرج دلوقتي',
  'Stay signed in': 'خليني داخل',
  'Your shift is closed. Log out now so the next cashier can sign in with their own account.': 'ورديتك اتقفلت. اعمل خروج دلوقتي علشان زميلك يدخل بحسابه.',
  'Signing out…': 'جاري الخروج…',
  'Starting…': 'جاري البدء…',
  'A shift is opened under your account and every sale you make is recorded in it.': 'الوردية بتتفتح باسمك وكل عملية بيع بتعملها بتتسجل عليها.',
  'Enter a valid amount.': 'اكتب مبلغ صحيح.',

  // ---------------------------------------------------------------- sales history
  'Receipts': 'الإيصالات',
  'Receipt': 'الإيصال',
  'Receipt #{number}': 'إيصال رقم {number}',
  'Receipt number': 'رقم الإيصال',
  'Receipt details': 'تفاصيل الإيصال',
  'Search receipt number, product or cashier': 'دوّر برقم الإيصال أو المنتج أو الكاشير',
  'Date range': 'الفترة',
  'Today': 'النهارده',
  'Yesterday': 'امبارح',
  'This week': 'الأسبوع ده',
  'This month': 'الشهر ده',
  'Last month': 'الشهر اللي فات',
  'Custom': 'فترة مخصصة',
  'Any time': 'أي وقت',
  'All payments': 'كل طرق الدفع',
  'All shifts': 'كل الورديات',
  'Shift': 'الوردية',
  'Total sales': 'إجمالي المبيعات',
  'Receipts shown': 'الإيصالات المعروضة',
  'No sales found': 'مفيش مبيعات',
  'Try a different search or a wider date range.': 'جرب بحث تاني أو فترة أطول.',
  'Waiting to be sent': 'مستني يتبعت',
  'These sales are saved on this device and will be sent to the server automatically.': 'المبيعات دي محفوظة على الجهاز وهتتبعت للسيرفر لوحدها.',
  'Offline receipt P{number}': 'إيصال أوفلاين P{number}',
  'Order': 'الطلب',
  'Customer': 'العميل',
  'Unit price': 'سعر الوحدة',
  'Line total': 'إجمالي الصنف',
  'Print receipt': 'اطبع الإيصال',
  'Reprint': 'إعادة طباعة',
  'Date & time': 'التاريخ والوقت',
  'Status': 'الحالة',
  'Showing saved sales from this device while the server is not responding.': 'بنعرض المبيعات المحفوظة على الجهاز لحد ما السيرفر يرد.',

  // ---------------------------------------------------------------- receipt
  'Thank you for visiting': 'شكراً لزيارتكم',
  'Receipt width': 'عرض الإيصال',
  'Preview and print': 'معاينة وطباعة',
  'Printed': 'اتطبع',
  'Paid by': 'الدفع',
  'Served by': 'الكاشير',
  'Not synced yet': 'لسه متبعتش',
  'Offline receipt number': 'رقم إيصال أوفلاين',

  // ---------------------------------------------------------------- shift history
  'Your shifts': 'وردياتك',
  'Opened': 'اتفتحت',
  'Closed': 'اتقفلت',
  'Open': 'مفتوحة',
  'Duration': 'المدة',
  'Opening cash': 'نقدية أول الوردية',
  'Shift report': 'تقرير الوردية',
  'Print report': 'اطبع التقرير',
  'Shift details': 'تفاصيل الوردية',
  'Overview of the shift': 'ملخص الوردية',
  'Activity': 'الحركة',
  'Shift opened': 'الوردية اتفتحت',
  'Shift closed by {name}': 'الوردية اتقفلت بواسطة {name}',
  'No shifts yet': 'لسه مفيش ورديات',
  'A shift is created when you open one from the Point of Sale.': 'الوردية بتتعمل لما تفتحها من نقطة البيع.',
  'Search shift number or date': 'دوّر برقم الوردية أو التاريخ',
  '{hours}h {minutes}m': '{hours} س {minutes} د',
  'Sales count': 'عدد المبيعات',
  'Top products': 'أكتر المنتجات مبيعاً',
  'Payments': 'طرق الدفع',
  'Cashier name': 'اسم الكاشير',
  'Business date': 'تاريخ يوم العمل',
  'Generated': 'اتعمل',
  'Show': 'اعرض',
  'Hide': 'اخفي',
  'Could not load shift history': 'مقدرناش نحمّل سجل الورديات',
  'Could not load sales': 'مقدرناش نحمّل المبيعات',
  'Could not load the shift': 'مقدرناش نحمّل الوردية',
  'In': 'داخل',
  'Sale': 'بيع',

  // ---------------------------------------------------------------- POS, receipts, shift dialogs (V2)
  'Print request sent to the configured Windows default printer. If no receipt comes out, check the printer and retry; the sale remains saved.': 'طلب الطباعة اتبعت للطابعة الافتراضية. لو الإيصال ماطلعش، اتأكد من الطابعة وجرّب تاني؛ البيعة متسجلة.',
  'The browser print dialog was opened. Select the Xprinter queue; if it does not print, check the printer and retry. The sale remains saved.': 'شاشة الطباعة اتفتحت. اختار طابعة Xprinter؛ لو ماطبعتش، اتأكد من الطابعة وجرّب تاني. البيعة متسجلة.',
  'The saved receipt could not be sent to the printer: {message}': 'الإيصال ماتبعتش للطابعة: {message}',
  'The saved receipt could not be sent to the printer.': 'الإيصال ماتبعتش للطابعة.',
  'Shift {number}': 'وردية {number}',
  'Shift number pending sync': 'رقم الوردية لسه بيتبعت',
  'Receipt #P{number} (offline provisional)': 'إيصال #P{number} (مؤقت من غير نت)',
  'offline provisional #{number}': 'مؤقت من غير نت #{number}',
  'Sale synchronized': 'البيعة اتبعتت للسيرفر',
  'Sale saved on this device': 'البيعة اتحفظت على الجهاز',
  'Sale completed': 'البيعة خلصت',
  'Receipt preview': 'معاينة الإيصال',
  'The sale is saved on this device. Printing uses this receipt and will not create another sale.': 'البيعة متسجلة على الجهاز. الطباعة بتستخدم الإيصال ده ومش هتعمل بيعة تانية.',
  'Reprinting uses this saved sale; it will not create another receipt.': 'إعادة الطباعة بتستخدم البيعة المتسجلة؛ مش هتعمل إيصال جديد.',
  'Close receipt preview': 'اقفل معاينة الإيصال',
  'Receipt paper width': 'عرض ورق الإيصال',
  '80 mm (default)': '80 مم (الافتراضي)',
  'Direct printing is enabled for the Windows default printer. Paper width is configured in that printer’s preferences.': 'الطباعة المباشرة شغالة على الطابعة الافتراضية. عرض الورق بيتظبط من إعدادات الطابعة.',
  'The print dialog opens. Select the Xprinter queue; the saved receipt width is used for printing and PDF export.': 'شاشة الطباعة هتفتح. اختار طابعة Xprinter؛ عرض الإيصال المحفوظ هو اللي هيتطبع.',
  'OK': 'تمام',
  'Sending…': 'بيتبعت…',
  'Customer receipt': 'إيصال العميل',
  'Invoice / Customer Name': 'اسم العميل / الفاتورة',
  'Payment Method': 'طريقة الدفع',
  'TOTAL': 'الإجمالي',
  'Thank you for visiting CHRISTO CAFE': 'شكراً لزيارتك CHRISTO CAFE',
  '{count} records waiting to be sent': '{count} عملية مستنية تتبعت',
  'Offline · saved records shown': 'من غير نت · بيظهر المحفوظ على الجهاز',
  'All records sent': 'كل العمليات اتبعتت',
  'Completed receipts': 'الإيصالات المكتملة',
  'Sales total': 'إجمالي المبيعات',
  'Synchronization': 'المزامنة',
  'This report is for the selected shift.': 'التقرير ده للوردية اللي اخترتها.',
  'Still open': 'لسه مفتوحة',
  'Offline totals use the records saved on this device.': 'الإجماليات من غير نت محسوبة من اللي متسجل على الجهاز.',
  'Shift totals': 'إجماليات الوردية',
  'Unavailable': 'مش متاح',
  'Unavailable while offline': 'مش متاح من غير نت',
  'Available to administrators only': 'متاح للمدير بس',
  'Inventory cost data is incomplete': 'بيانات تكلفة المخزون ناقصة',
  'Inventory cost data is unavailable': 'بيانات تكلفة المخزون مش متاحة',
  'Pending sales do not have synchronized inventory costs yet': 'المبيعات اللي لسه ماتبعتتش مالهاش تكلفة لسه',
  'Enter the opening cash as a number of 0 or more.': 'اكتب فلوس الدرج في البداية كرقم صفر أو أكتر.',
  'Confirm cashier account': 'أكّد حساب الكاشير',
  'Please confirm that you are logged into the correct cashier account before starting your shift. All sales and transactions during this shift will be recorded under this account.': 'اتأكد إنك داخل على حساب الكاشير الصح قبل ما تبدأ ورديتك. كل المبيعات في الوردية دي هتتسجل على الحساب ده.',
  'Opening cash in EGP': 'فلوس الدرج في البداية بالجنيه',
  'Yes, Start My Shift': 'أيوه، ابدأ ورديتي',
  'Your shift has been closed successfully. Please make sure you log out of your account before leaving this register, so the next cashier cannot use your account.': 'ورديتك اتقفلت. اتأكد إنك تخرج من حسابك قبل ما تسيب الكاشير، عشان اللي بعدك مايستخدمش حسابك.',
  'Stay Logged In': 'خليني داخل',
  'Logging out…': 'بيخرج…',
  'Retry Logout': 'جرّب الخروج تاني',
  'Logout Now': 'اخرج دلوقتي',
  'A price for {name} has not been set yet.': 'لسه ماتحطش سعر لـ {name}.',
  'This option would result in a negative price. Ask an administrator to correct it.': 'الاختيار ده هيخلي السعر بالسالب. كلّم المدير يصلحه.',
  'This shift is not available in local storage. Reconnect before closing it.': 'الوردية دي مش محفوظة على الجهاز. اتصل بالسيرفر الأول وبعدين اقفلها.',
  'Point of Sale': 'نقطة البيع',
  'Make a sale': 'عمل بيعة',
  'Choose products and payment method, then save and print a receipt.': 'اختار المنتجات وطريقة الدفع، وبعدين احفظ واطبع الإيصال.',
  'Another cashier’s shift is active': 'فيه وردية كاشير تاني مفتوحة',
  'Open a shift to begin': 'افتح وردية عشان تبدأ',
  'Only one cashier shift can be active on this terminal at a time.': 'ينفع وردية كاشير واحدة بس تكون مفتوحة على الجهاز ده.',
  'Record opening cash, then opening and closing times are saved automatically.': 'سجّل فلوس الدرج في البداية، ووقت الفتح والقفل بيتسجلوا لوحدهم.',
  'Open my shift': 'افتح ورديتي',
  'Loading the product catalog…': 'بنحمّل المنتجات…',
  'No products yet': 'لسه مفيش منتجات',
  'An administrator needs to add products before the cashier can create sales.': 'المدير لازم يضيف منتجات الأول عشان الكاشير يقدر يبيع.',
  'Everything': 'الكل',
  'Price needed': 'محتاج سعر',
  'Options': 'اختيارات',
  'No matching products': 'مفيش منتجات مطابقة',
  'Try a different search or category.': 'جرّب كلمة تانية أو قسم تاني.',
  'New sale': 'بيعة جديدة',
  'Clear': 'امسح',
  'Dine-in': 'صالة',
  'Your order is empty': 'الطلب فاضي',
  'Select a product to add it here.': 'اختار منتج عشان يتضاف هنا.',
  'Remove {name}': 'شيل {name}',
  'required': 'مطلوب',
  'Customer / Table Name': 'اسم العميل / الترابيزة',
  'Customer / table name (optional)': 'اسم العميل / الترابيزة (اختياري)',
  'Saving sale…': 'بنحفظ البيعة…',
  'Choose a payment method to complete the sale.': 'اختار طريقة الدفع عشان تكمّل البيعة.',
  'Saved on this device first · {count} waiting to be sent': 'بيتحفظ على الجهاز الأول · {count} مستني يتبعت',
  'Choose an option or add the standard product.': 'اختار نوع أو ضيف المنتج العادي.',
  'Standard': 'عادي',
  'Close this shift?': 'تقفل الوردية دي؟',
  'New sales will need a new shift. The shift report stays available in Shift history.': 'البيع بعد كده محتاج وردية جديدة. تقرير الوردية هيفضل موجود في سجل الورديات.',
  'Cannot reach the CHRISTO CAFE server on this computer. Start the application with the CHRISTO CAFE shortcut and try again. An internet connection is not required.': 'السيرفر على الجهاز ده مش بيرد. شغّل البرنامج من اختصار CHRISTO CAFE وجرّب تاني. مش محتاج نت.',

  // ---------------------------------------------------------------- sign-in
  'Sign in': 'دخول',
  'Username': 'اسم المستخدم',
  'Password': 'كلمة السر',
};

export const arabicDictionary: Readonly<Record<string, string>> = AR;
