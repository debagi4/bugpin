// fork
import type { EmailTemplate } from '@shared/types';
import { reporterPriorityChangeHtml } from '../styles.js';

const ru: EmailTemplate = {
  subject: 'Изменён приоритет вашего отчёта об ошибке: {{report.title}}',
  html: reporterPriorityChangeHtml({
    headerTitle: 'Приоритет отчёта изменён',
    intro: 'Приоритет вашего отчёта об ошибке изменён.',
    outro: 'Спасибо за ваш отчёт. Мы будем сообщать вам обо всех изменениях.',
  }),
};

export default ru;
