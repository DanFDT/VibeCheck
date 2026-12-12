// A mood someone types in themselves ("cozy", "gym day", "missing home")

const MOOD_WORDS = new Map([
    ['joyful', [
        'happy', 'happi', 'joy', 'excit', 'hype', 'fun', 'party', 'celebrat', 'sunny',
        'cheer', 'great', 'good', 'blessed', 'grateful', 'thankful', 'proud', 'yay',
        'lit', 'vibing', 'energ', 'bright', 'summer', 'beach', 'birthday', 'win',
        '행복', '신나', '신남', '기쁨', '기뻐', '좋아', '최고', '설레',
    ]],
    ['romantic', [
        'love', 'lovely', 'crush', 'date', 'cute', 'sweet', 'butterfl', 'romant',
        'kiss', 'heart', 'babe', 'baby', 'together', 'couple', 'flirt', 'adore',
        '사랑', '데이트', '연애', '두근',
    ]],
    ['calm', [
        'calm', 'chill', 'cozy', 'cosy', 'relax', 'peace', 'sleep', 'tired', 'lazy',
        'comfy', 'quiet', 'slow', 'zen', 'rest', 'soft', 'warm', 'coffee', 'tea',
        'sunday', 'morning', 'breeze', 'nap', 'content', 'mellow', 'study', 'reading',
        '평온', '편안', '여유', '피곤', '졸려', '느긋', '힐링',
    ]],
    ['nostalgic', [
        'nostalg', 'miss', 'memor', 'throwback', 'old', 'childhood', 'home', 'remember',
        'past', 'retro', 'vintage', 'reminisc', 'longing', 'yearn', 'back then',
        'graduat', 'friends', 'school',
        '추억', '그리', '향수', '옛날', '보고싶',
    ]],
    ['melancholy', [
        'sad', 'lonely', 'alone', 'down', 'blue', 'heartbr', 'cry', 'crying', 'empty',
        'gloom', 'rain', 'lost', 'hurt', 'broken', 'tear', 'grief', 'depress', 'bored',
        'meh', 'sigh', 'gray', 'grey', 'cold',
        '슬퍼', '슬픔', '우울', '외로', '눈물', '쓸쓸', '허전',
    ]],
    ['tense', [
        'angry', 'anger', 'mad', 'stress', 'annoy', 'rage', 'furious', 'intense',
        'gym', 'workout', 'grind', 'anxious', 'anxiety', 'nervous', 'exam', 'deadline',
        'pressure', 'fight', 'hustle', 'focus', 'pumped', 'beast',
        '화나', '빡', '스트레스', '긴장', '불안', '짜증', '시험',
    ]],
    ['dark', [
        'dark', 'moody', 'myster', 'night', 'late', 'midnight', 'spooky', 'edgy',
        'villain', 'shadow', 'creepy', 'eerie', 'gothic', 'goth', 'noir',
        'insomnia', 'void', 'storm',
        '어둠', '어두', '새벽', '밤', '몽환',
    ]],
]);

// Longest key first, so "moody"
const KEYS = [...MOOD_WORDS]
    .flatMap(([mood, words]) => words.map((word) => ({ word, mood })))
    .sort((a, b) => b.word.length - a.word.length);

export const MOOD_LABEL_MAX = 24;

// Korean keys are short by nature (행복
function isShortEnglish(key) {
    return key.length < 4 && /^[a-z]+$/.test(key);
}

// What someone typed, tidied: one line, single spaces, at most 24 letters
export function cleanMoodLabel(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, MOOD_LABEL_MAX);
}

// The built in mood closest to the words, or `fallback` when none of the words is known
export function moodFromWords(text, fallback) {
    const words = String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    for (const word of words) {
        const hit = KEYS.find(({ word: key }) => (isShortEnglish(key) ? word === key : word.startsWith(key)));
        if (hit) return hit.mood;
    }
    // A phrase like "back then" spans two words, so try the whole text too
    const whole = String(text || '').toLowerCase();
    const phrase = KEYS.find(({ word }) => word.includes(' ') && whole.includes(word));
    return phrase ? phrase.mood : fallback;
}
