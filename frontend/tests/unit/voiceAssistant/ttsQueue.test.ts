import { pullSentences } from '@/voiceAssistant/ttsQueue';

describe('pullSentences', () => {
  it('keeps an unfinished phrase together instead of cutting it mid-sentence', () => {
    const phrase =
      'Сейчас я расскажу довольно длинную мысль без точки, которая раньше резалась примерно через восемьдесят символов и давала паузу';
    expect(phrase.length).toBeGreaterThan(90);
    expect(pullSentences(phrase)).toEqual({ sentences: [], rest: phrase });
  });

  it('emits a finished sentence and keeps the unfinished tail', () => {
    expect(pullSentences('Привет. Как дела')).toEqual({
      sentences: ['Привет.'],
      rest: 'Как дела',
    });
  });

  it('splits only on sentence endings', () => {
    expect(pullSentences('Первое предложение. Второе тоже готово! Хвост')).toEqual({
      sentences: ['Первое предложение.', 'Второе тоже готово!'],
      rest: 'Хвост',
    });
  });
});
