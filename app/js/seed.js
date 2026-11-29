import { EPOCH } from './model.js';

const BIG = { kind: 'double', sets: 3, repMin: 5, repMax: 8 };
const ACC = { kind: 'double', sets: 3, repMin: 8, repMax: 12 };
const INCREMENT_KG = { barbell: 2.5, dumbbell: 2, machine: 2.5, cable: 2.5, bodyweight: 2.5, other: 2.5 };

export const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// [name, equipment, primary, secondary, progression, aliases]
const ROWS = [
  ['Bench Press (Barbell)', 'barbell', 'chest', 'triceps shoulders', BIG, 'Bench Press|Flat Bench Press'],
  ['Incline Bench Press (Barbell)', 'barbell', 'chest shoulders', 'triceps', ACC, 'Incline Bench Press'],
  ['Squat (Barbell)', 'barbell', 'quads glutes', 'hamstrings', BIG, 'Squat|Back Squat'],
  ['Front Squat (Barbell)', 'barbell', 'quads', 'glutes', BIG, 'Front Squat'],
  ['Deadlift (Barbell)', 'barbell', 'hamstrings glutes back', 'quads', BIG, 'Deadlift|Conventional Deadlift'],
  ['Romanian Deadlift (Barbell)', 'barbell', 'hamstrings', 'glutes back', ACC, 'Romanian Deadlift|RDL'],
  ['Overhead Press (Barbell)', 'barbell', 'shoulders', 'triceps', BIG, 'Overhead Press|OHP|Military Press|Shoulder Press (Barbell)'],
  ['Bent Over Row (Barbell)', 'barbell', 'back', 'biceps', BIG, 'Barbell Row|Bent Over Row'],
  ['Hip Thrust (Barbell)', 'barbell', 'glutes', 'hamstrings', ACC, 'Hip Thrust'],
  ['Bicep Curl (Barbell)', 'barbell', 'biceps', '', ACC, 'Barbell Curl'],
  ['Skullcrusher (Barbell)', 'barbell', 'triceps', '', ACC, 'Skullcrusher|Lying Triceps Extension'],
  ['Bench Press (Dumbbell)', 'dumbbell', 'chest', 'triceps shoulders', ACC, 'Dumbbell Bench Press'],
  ['Incline Bench Press (Dumbbell)', 'dumbbell', 'chest shoulders', 'triceps', ACC, 'Incline Dumbbell Press'],
  ['Shoulder Press (Dumbbell)', 'dumbbell', 'shoulders', 'triceps', ACC, 'Dumbbell Shoulder Press|Seated Dumbbell Press'],
  ['Lateral Raise (Dumbbell)', 'dumbbell', 'shoulders', '', ACC, 'Lateral Raise|Side Lateral Raise'],
  ['Bicep Curl (Dumbbell)', 'dumbbell', 'biceps', '', ACC, 'Dumbbell Curl'],
  ['Hammer Curl (Dumbbell)', 'dumbbell', 'biceps', '', ACC, 'Hammer Curl'],
  ['Dumbbell Row', 'dumbbell', 'back', 'biceps', ACC, 'One Arm Dumbbell Row|Bent Over Row (Dumbbell)'],
  ['Romanian Deadlift (Dumbbell)', 'dumbbell', 'hamstrings', 'glutes', ACC, 'Dumbbell RDL'],
  ['Lunge (Dumbbell)', 'dumbbell', 'quads glutes', 'hamstrings', ACC, 'Dumbbell Lunge|Lunge'],
  ['Goblet Squat', 'dumbbell', 'quads glutes', '', ACC, 'Goblet Squat (Dumbbell)'],
  ['Chest Fly (Dumbbell)', 'dumbbell', 'chest', '', ACC, 'Dumbbell Fly'],
  ['Triceps Extension (Dumbbell)', 'dumbbell', 'triceps', '', ACC, 'Overhead Triceps Extension (Dumbbell)'],
  ['Leg Press (Machine)', 'machine', 'quads glutes', 'hamstrings', ACC, 'Leg Press'],
  ['Leg Extension (Machine)', 'machine', 'quads', '', ACC, 'Leg Extension'],
  ['Seated Leg Curl (Machine)', 'machine', 'hamstrings', '', ACC, 'Seated Leg Curl'],
  ['Lying Leg Curl (Machine)', 'machine', 'hamstrings', '', ACC, 'Lying Leg Curl'],
  ['Chest Press (Machine)', 'machine', 'chest', 'triceps shoulders', ACC, 'Chest Press'],
  ['Shoulder Press (Machine)', 'machine', 'shoulders', 'triceps', ACC, 'Machine Shoulder Press'],
  ['Hack Squat (Machine)', 'machine', 'quads glutes', '', ACC, 'Hack Squat'],
  ['Butterfly (Pec Deck)', 'machine', 'chest', '', ACC, 'Pec Deck|Pec Fly'],
  ['Standing Calf Raise (Machine)', 'machine', 'calves', '', ACC, 'Calf Raise (Machine)|Standing Calf Raise'],
  ['Seated Calf Raise', 'machine', 'calves', '', ACC, 'Seated Calf Raise (Machine)'],
  ['Lat Pulldown (Cable)', 'cable', 'back', 'biceps', ACC, 'Lat Pulldown'],
  ['Seated Cable Row - V Grip (Cable)', 'cable', 'back', 'biceps', ACC, 'Seated Cable Row|Seated Row (Cable)'],
  ['Triceps Pushdown', 'cable', 'triceps', '', ACC, 'Triceps Pushdown (Cable)|Tricep Pushdown'],
  ['Triceps Rope Pushdown', 'cable', 'triceps', '', ACC, 'Rope Pushdown'],
  ['Face Pull', 'cable', 'shoulders', 'back', ACC, 'Face Pull (Cable)'],
  ['Cable Fly Crossovers', 'cable', 'chest', '', ACC, 'Cable Crossover|Cable Fly'],
  ['Bicep Curl (Cable)', 'cable', 'biceps', '', ACC, 'Cable Curl'],
  ['Cable Crunch', 'cable', 'abs', '', ACC, 'Kneeling Cable Crunch'],
  ['Pull Up', 'bodyweight', 'back', 'biceps', ACC, 'Pull-up|Pullup|Pull Up (Weighted)'],
  ['Chin Up', 'bodyweight', 'back biceps', '', ACC, 'Chin-up|Chinup'],
  ['Push Up', 'bodyweight', 'chest', 'triceps shoulders', ACC, 'Push-up|Pushup'],
  ['Chest Dip', 'bodyweight', 'chest triceps', 'shoulders', ACC, 'Dip|Dips|Triceps Dip'],
  ['Hanging Leg Raise', 'bodyweight', 'abs', '', ACC, 'Leg Raise'],
  ['Crunch', 'bodyweight', 'abs', '', ACC, 'Crunches'],
];

const words = (s) => (s ? s.split(' ') : []);

/** @type {Record<string, import('./model.js').Exercise>} */
export const SEED = Object.fromEntries(ROWS.map(([name, equipment, primary, secondary, progression, aliases]) => {
  const id = slug(name);
  return [id, {
    id, name, aliases: aliases.split('|'), equipment, primary: words(primary), secondary: words(secondary),
    incrementKg: INCREMENT_KG[equipment], progression: { ...progression }, updatedAt: EPOCH, deleted: false,
  }];
}));
