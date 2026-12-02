/**
 * اختبار وحدة matchFacesToPeople + reconcileTraitsWithDesc — الحالات الحدية.
 * التشغيل: bun scripts/test-match-faces.ts
 */
import {
  matchFacesToPeople,
  reconcileTraitsWithDesc,
  personLabelAr,
  ageCategoryAr,
  type SceneFace,
  type PersonTraits,
} from "../src/lib/composer-engine";

let pass = 0;
let fail = 0;
function check(name: string, got: number[], want: number[]) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`✓ ${name}: [${got}]`); }
  else { fail++; console.log(`✗ ${name}: got [${got}] want [${want}]`); }
}

// حالة 1: مشهد رجل(يسار)+امرأة(يمين)، شخصان رجل+امرأة
const scene1: SceneFace[] = [
  { index: 0, cx: 0.35, gender: "male", age: 37 },
  { index: 1, cx: 0.72, gender: "female", age: 27 },
];
const people1 = [
  { gender: "male" as const, age: 47, faces: 1, src: "genderage" as const },
  { gender: "female" as const, age: 29, faces: 1, src: "genderage" as const },
];
check("رجل يسار + امرأة يمين", matchFacesToPeople(scene1, people1), [0, 1]);

// حالة 2 (الخلط الذي تشكو منه): المولّد عكس المواضع — امرأة يسار ورجل يمين
const scene2: SceneFace[] = [
  { index: 0, cx: 0.30, gender: "female", age: 25 },
  { index: 1, cx: 0.70, gender: "male", age: 40 },
];
check("عكس المواضع: رجل→يمين امرأة→يسار", matchFacesToPeople(scene2, people1), [1, 0]);

// حالة 3: الطفل — genderage يبالغ (طفل 6y قُدّر 23y) لكن وجه مشهد الطفل صغير
const scene3: SceneFace[] = [
  { index: 0, cx: 0.25, gender: "male", age: 45 },  // رجل
  { index: 1, cx: 0.55, gender: "female", age: 33 }, // امرأة
  { index: 2, cx: 0.80, gender: "male", age: 12 },  // ولد حقيقي
];
const people3 = [
  { gender: "male" as const, age: 45, faces: 1, src: "genderage" as const },
  { gender: "female" as const, age: 33, faces: 1, src: "genderage" as const },
  { gender: "male" as const, age: 23, faces: 1, src: "genderage" as const }, // الطفل المُبالغ في عمره
];
const m3 = matchFacesToPeople(scene3, people3);
console.log(`  (طفل مُقدَّر 23y مقابل وجوه 45/33/12): ${JSON.stringify(m3)}`);
check("طفل بين رجلين — العمر الأصغر يفوز", m3, [0, 1, 2]);

// حالة 4: وجوه بلا جنس (genderage فشل) — يسقط للتمركز
const scene4: SceneFace[] = [
  { index: 0, cx: 0.30, gender: null, age: null },
  { index: 1, cx: 0.75, gender: null, age: null },
];
check("بلا جنس — ترتيب مواقع", matchFacesToPeople(scene4, people1), [0, 1]);

// حالة 5: عكس تمامًا — الشخص الأول امرأة والثاني رجل مع وجه رجل أولًا
const people5 = [
  { gender: "female" as const, age: 29, faces: 1, src: "genderage" as const },
  { gender: "male" as const, age: 47, faces: 1, src: "genderage" as const },
];
check("امرأة أولًا مع وجه رجل أولًا", matchFacesToPeople(scene1, people5), [1, 0]);

// حالة 6: شخصان من نفس الجنس — الموقع يحسم
const scene6: SceneFace[] = [
  { index: 0, cx: 0.28, gender: "male", age: 30 },
  { index: 1, cx: 0.72, gender: "male", age: 55 },
];
const people6 = [
  { gender: "male" as const, age: 52, faces: 1, src: "genderage" as const },
  { gender: "male" as const, age: 28, faces: 1, src: "genderage" as const },
];
check("رجلان — العمر والموقع", matchFacesToPeople(scene6, people6), [1, 0]);

console.log(`\nالنتيجة: ${pass} نجح / ${fail} فشل`);

// ============ مصالحة genderage مع وصف VLM (تصنيف الأطفال) ============
console.log("\n— مصالحة سمات الأطفال —");
function checkTrait(name: string, got: PersonTraits, wantAge: number | null, wantGender: string) {
  const okG = wantGender === `${got.gender}`;
  const okA = wantAge != null && got.age != null && Math.abs(got.age - wantAge) <= 2;
  if (okG && okA) { pass++; console.log(`✓ ${name}: ${got.gender} ~${got.age}y (${got.src})`); }
  else { fail++; console.log(`✗ ${name}: got ${got.gender} ~${got.age}y want ${wantGender} ~${wantAge}y`); }
}

// الحالة الحقيقية المكتشفة: طفل 6 سنوات genderage قاله 23y
const boy: PersonTraits = { gender: "male", age: 23, faces: 1, src: "genderage" };
checkTrait("طفل «MALE CHILD, ~7y»", reconcileTraitsWithDesc({ ...boy }, "MALE CHILD, ~7y - short brown hair, blue t-shirt"), 7, "male");

// بيبي: genderage قال 20
const baby: PersonTraits = { gender: "female", age: 20, faces: 1, src: "genderage" };
checkTrait("بيبي «FEMALE BABY, ~2y»", reconcileTraitsWithDesc({ ...baby }, "FEMALE BABY, ~2y - cute dress"), 2, "female");

// طفلة صغيرة: genderage قال 18
const girl: PersonTraits = { gender: "female", age: 18, faces: 1, src: "genderage" };
checkTrait("بنت صغيرة «little girl ~6y»", reconcileTraitsWithDesc({ ...girl }, "FEMALE, ~6y - little girl with pigtails"), 6, "female");

// بالغ لا يتأثر: رجل 45 وصفه man
const man: PersonTraits = { gender: "male", age: 45, faces: 1, src: "genderage" };
const r1 = reconcileTraitsWithDesc({ ...man }, "MALE, ~45y - beard, gray suit");
if (r1.age === 45 && r1.src === "genderage") { pass++; console.log("✓ بالغ 45 لا يُمَس"); }
else { fail++; console.log(`✗ بالغ تغير: ${r1.age} ${r1.src}`); }

// مراهق: genderage قال 30 والوصف teen
const teen: PersonTraits = { gender: "male", age: 30, faces: 1, src: "genderage" };
checkTrait("مراهق «MALE TEEN, ~15y»", reconcileTraitsWithDesc({ ...teen }, "MALE TEEN, ~15y - school uniform"), 15, "male");

// بلا وصف لا يتغير
const noDesc = reconcileTraitsWithDesc({ ...boy }, undefined);
if (noDesc.age === 23) { pass++; console.log("✓ بلا وصف يبقى كما هو"); }
else { fail++; console.log(`✗ تغير بلا وصف: ${noDesc.age}`); }

// التسمية العربية للفئات
console.log("\n— التسميات العربية —");
const labels: [string, string, number | null, string][] = [
  ["رجل 45", ageCategoryAr("male", 45), null, "رجل"],
  ["امرأة 30", ageCategoryAr("female", 30), null, "امرأة"],
  ["ولد 7", ageCategoryAr("male", 7), null, "ولد"],
  ["بنت 9", ageCategoryAr("female", 9), null, "بنت"],
  ["بيبي ولد 2", ageCategoryAr("male", 2), null, "بيبي (ولد)"],
  ["مراهقة 15", ageCategoryAr("female", 15), null, "مراهقة"],
];
for (const [name, got, _x, want] of labels) {
  if (got === want) { pass++; console.log(`✓ ${name} → ${got}`); }
  else { fail++; console.log(`✗ ${name}: got «${got}» want «${want}»`); }
}

// ملصق شخص كامل
const lbl = personLabelAr({ gender: "male", age: 7, faces: 1, src: "genderage+vlm-desc" }, undefined, 2);
if (lbl.includes("ولد")) { pass++; console.log(`✓ personLabelAr: «${lbl}»`); }
else { fail++; console.log(`✗ personLabelAr: «${lbl}»`); }

console.log(`\nالإجمالي: ${pass} نجح / ${fail} فشل`);
process.exit(fail ? 1 : 0);
