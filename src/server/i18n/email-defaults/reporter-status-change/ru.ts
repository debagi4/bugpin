// fork
import type { EmailTemplate } from '@shared/types';
import { reporterStatusChangeHtml } from '../styles.js';

const ru: EmailTemplate = {
  subject: 'Обновление по вашему отчёту об ошибке: {{report.title}}',
  html: reporterStatusChangeHtml({
    headerTitle: 'Статус отчёта изменён',
    intro: 'Статус вашего отчёта об ошибке изменён.',
    teamMessageLabel: 'Сообщение от команды:',
    outro: 'Спасибо за ваш отчёт. Мы будем сообщать вам обо всех изменениях.',
  }),
};

export default ru;
