# লেন্স পাতা সাইটে বসানো

সহজ পথ: সাইটের মালিকের Google অ্যাকাউন্টে https://shell.cloud.google.com খুলে এই এক লাইন চালালে নিচের ১ থেকে ৪ নম্বর ধাপ নিজে হয়ে যায়:

```bash
curl -fsSLO https://raw.githubusercontent.com/sadekul464/sadekul-dagsuci/claude/exciting-newton-jsyzrb/lens-install.py && python3 lens-install.py
```

আগের অবস্থায় ফেরা: `python3 lens-install.py rollback`। কম্পিউটারের মূল ফোল্ডারেও বদলগুলো বসাতে হবে, নাহলে পরের আপলোডে লেন্স মুছে যাবে।

হাতে বসালে নিচের ধাপগুলো।

## ১. ফাইল

সাইটের ফোল্ডারে (`home.html` যেখানে আছে) রাখুন:

- `lens.html`
- `lens-ai.js`
- `docscan.js`
- `pdfsplit-lens.js` (উন্নত করা লেন্স, আলাদা করে দেওয়া)
- `share.js` (ফোনের ছবির ব্যাকগ্রাউন্ডের রং মোছার টিক, আলাদা করে দেওয়া)

শেষ দুটি সাইটে আগে থেকে আছে। বদলানোর আগে পুরোনো দুটির কপি রেখে দিন।

## ২. বাম পাশের মেনু

`side.js`-এ চারটি বদল।

খুঁজুন:
```
const page = $("rsq")
```
বদলে:
```
const page = $("lensPage") ? "ln" : $("rsq")
```

খুঁজুন:
```
const ICON = {
```
বদলে:
```
const ICON = { ln: '<path d="M3 8V6a3 3 0 0 1 3-3h2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2"/><circle cx="12" cy="12" r="3.6"/>',
```

খুঁজুন:
```
["dolil.html", "দলিল লেখা", "dl"],
```
বদলে:
```
["lens.html", "লেন্স", "ln"], ["dolil.html", "দলিল লেখা", "dl"],
```

খুঁজুন:
```
page === "dl" ? page
```
বদলে:
```
page === "dl" || page === "ln" ? page
```

## ৩. হোম পাতার কার্ড

`home.html`-এ "অন্যান্য" কার্ডের ঠিক উপরে বসান:

```html
<a href="lens.html" data-i="ln" class="k4"><b>লেন্স</b><span>ছবি থেকে লেখা তোলা ও অনুবাদ</span><em></em></a>
```

## ৪. AI-এর জন্য নিরাপত্তা নিয়ম

যেখানে সাইটের `Content-Security-Policy` লেখা আছে (সাধারণত `firebase.json`), সেখানে `connect-src 'self'`-এর পরে যোগ করুন:

```
https://generativelanguage.googleapis.com
```

এটা না করলে AI ছাড়া বাকি সব চলবে।

## ৫. AI চালু করা

সাইট আপলোডের পরে লেন্স পাতায় "AI key" চাপুন, সেখানে লেখা নিয়মে Gemini key বসান। প্রতিটি কম্পিউটার বা ফোনে একবার করে বসাতে হয়। key কোনো ফাইলে বা GitHub-এ লিখবেন না।

পাতাটি এখন শুধু এডমিন খুলতে পারেন। অন্য কাউকে দিতে হলে তার অনুমতিতে `ln` চালু করতে হবে।
