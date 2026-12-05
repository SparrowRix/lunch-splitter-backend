# **Telegram Bot \+ Mini App: Tushlik Cheklarini Taqsimlash Tizimi (Lunch Splitter)**

## **1\. Loyiha Maqsadi**

Ishxona Telegram guruhidagi (Forum Topics yoqilgan superguruh) **"Obeti"** mavzusida tushlik cheklarini avtomatik hisoblash, har bir ishtirokchining ulushini aniqlash, natijani jadval ko‘rinishida rasm qilib guruhga yuborish va hamkasblar o‘rtasidagi qarz/to‘lov holatini kuzatib borish uchun **Telegram Bot \+ Telegram Mini App** yaratish.

## **2\. Asosiy Funksional Talablar**

### **2.1. Telegram Guruh va Mavzu (Topic) Integratsiyasi**

> * Bot superguruhga qo‘shiladi va kerakli ruxsatlarga ega bo‘ladi.  
> * Guruh **Forum Topics** (teglar/mavzular) rejimida ishlaydi.  
> * Barcha hisob-kitob natijalari aynan **"Obeti"** mavzusiga (message\_thread\_id orqali) yuborilishi shart.  
> * Mini App guruh kontekstida ochilganda guruh a’zolari bazasi bilan bog‘lana olishi kerak.

### **2.2. Chek va To‘lovchi Ma’lumotlarini Kiritish (Mini App)**

> 1. **Chekni yuklash / tanlash:**  
   * Foydalanuvchi chek rasmini yuklaydi (qo‘shimcha imkoniyat sifatida OCR/AI orqali chekdagi taomlar, miqdor va narxlarni avtomatik o‘qib olish va tahrirlash imkoni bo‘lishi kerak) yoki pozitsiyalarni qo‘lda kiritadi.  
   * Xizmat haqi foizi (masalan, 15%) va umumiy summa hisoblanadi.  
> 2. **To‘lovchini belgilash ("Kim to‘ladi?"):**  
   * Ro‘yxatdan **guruh a’zolaridan birini** tanlash imkoni.  
   * Agar to‘lovchi guruh a’zosi bo‘lmasa, uning **ismini qo‘lda kiritish** imkoni.  
   * To‘lovchining **karta raqami** (va ixtiyoriy ravishda karta egasi ismi/bank nomi) kiritiladi va keyingi safarlar uchun saqlab qo‘yiladi.  
> 3. **Ishtirokchilarni tanlash:**  
   * Tushlikda qatnashganlarni guruh a’zolari ro‘yxatidan belgilash.  
   * Guruh a’zosi bo‘lmagan mehmonlarni qo‘lda qo‘shish imkoni.

### **2.3. Xarajatlarni Taqsimlash Logikasi**

> * Chekdagi har bir taom/pozitsiya (masalan: *Патыр*, *Чай с лимоном*, *Хаш*, *Уйгурский лагман*, *Норын*, *Гушт сай*, *Ток дулма* va h.k.) bo‘yicha **kim nima yegani** belgilanadi.  
> * Bitta taom yoki umumiy pozitsiyani (masalan, choy, non, salat) bir nechta ishtirokchi tanlasa, ushbu pozitsiya summasi tanlaganlar o‘rtasida teng taqsimlanadi.  
> * Har bir ishtirokchining yegan taomlari summasiga xizmat haqi (15%) proporsional ravishda qo‘shiladi va yakuniy to‘lov summasi chiqariladi.  
> * Umumiy yig‘indi chekdagi yakuniy summaga (Итого к оплате) aniq mos kelishi (yaxlitlash farqlari nazorat qilinishi) kerak.

### **2.4. Natijani Jadval Rasm Ko‘rinishida Yuborish va "To‘ladim" Tugmasi**

> * Hisob-kitob tasdiqlangach, backend barcha ishtirokchilar va ularning to‘lashi kerak bo‘lgan summalari, shuningdek to‘lovchi karta raqami aks etgan chiroyli **jadval rasmini (PNG)** generatsiya qiladi.  
> * Bot ushbu rasmni guruhning **"Obeti"** mavzusiga (sendPhoto \+ message\_thread\_id) yuboradi.  
> * Rasm ostiga inline tugma biriktiriladi: **To‘ladim**.  
> * **Individual holat mantig‘i:**  
  * Guruh a’zosi rasm ostidagi **To‘ladim** tugmasini bosganda, faqat shu foydalanuvchi (telegram\_user\_id) uchun ushbu chek bo‘yicha holat **"To‘langan"** ga o‘zgaradi va unga bu haqda bildirishnoma (answerCallbackQuery) ko‘rsatiladi.  
  * Qolgan foydalanuvchilar tugmani bosmagunicha ular uchun to‘lanmagan holatda turadi va ular bemalol **To‘ladim** tugmasini bosa olishadi.  
  * Agar foydalanuvchi o‘z ulushini allaqachon to‘lagan bo‘lsa va tugmani qayta bossa, unga *"Siz ushbu chek uchun to‘lovni allaqachon tasdiqlagansiz"* degan xabar chiqadi.  
  * *(Ixtiyoriy qulaylik)* Rasm caption qismida kimlar to‘lagani va kimlar hali to‘lamagani statusi yangilanib turishi mumkin.

### **2.5. Shaxsiy Qarzlar Balansi (Mini App Ichida)**

Mini App ochilganda foydalanuvchi o‘zining joriy moliyaviy holatini aniq ko‘rishi kerak:

> 1. **Men kimga qarzdorman:**  
   * Qaysi hamkasbga yoki tashqi to‘lovchiga qancha qarz ekanligi.  
   * Qaysi sana va qaysi chek bo‘yicha ekanligi, hamda to‘lovchining karta raqami (nusxa olish tugmasi bilan).  
   * Shu yerdan turib ham **"To‘ladim"** deb belgilash imkoni.  
> 2. **Menga kimlar qarzdor:**  
   * Agar foydalanuvchi tushlik pulini to‘lagan bo‘lsa, qaysi ishtirokchilar unga qancha pul o‘tkazishi kerakligi va kimlar to‘lab bo‘lgani ro‘yxati.

## **3\. Tavsiya Etiladigan Texnik Arxitektura**

> * **Backend:** Node.js / TypeScript (NestJS)  
> * **Ma’lumotlar bazasi:** PostgreSQL  
  * users (id, telegram\_id, full\_name, username, default\_card\_number, is\_group\_member)  
  * bills (id, group\_id, thread\_id, payer\_id, payer\_name, payer\_card, subtotal, service\_fee\_percent, total\_amount, receipt\_image\_url, summary\_message\_id, created\_at)  
  * bill\_items (id, bill\_id, name, quantity, total\_price)  
  * bill\_item\_shares (id, bill\_item\_id, user\_id, share\_ratio)  
  * bill\_payments (id, bill\_id, user\_id, amount\_due, status: PENDING \| PAID, paid\_at)  
> * **Rasm Generatsiyasi:** HTML/CSS shablondan Puppeteer yoki @napi-rs/canvas / sharp yordamida tiniq PNG jadval yasash.  
> * **Frontend (Telegram Mini App):** React yoki Angular \+ Telegram WebApp SDK (initData autentifikatsiyasi bilan).

## **4\. AI / Dasturchi Uchun Bajarish Bosqichlari**

> 1. **1-bosqich:** PostgreSQL ma’lumotlar bazasi sxemasini va ulushlarni (15% xizmat haqi bilan) aniq hisoblovchi biznes logikani yozish.  
> 2. **2-bosqich:** Telegram Botni sozlash: guruh a’zolarini sinxronlash, "Obeti" message\_thread\_id ni saqlash, jadval rasmini generatsiya qilib yuborish va To‘ladim callback tugmasini har bir user uchun alohida qayta ishlash.  
> 3. **3-bosqich:** Telegram Mini App interfeysini yaratish:  
   * Chek yaratish va taomlarni ishtirokchilarga biriktirish ekrani;  
   * To‘lovchi va karta raqamini kiritish formasi;  
   * "Mening qarzlarim" va "Menga qarzdorlar" boshqaruv paneli.  
> 4. **4-bosqich (Bonus):** Chek rasmidan taomlar ro‘yxati va narxlarini Vision AI / OCR orqali avtomatik o‘qib formani to‘ldirish funksiyasini ulash.