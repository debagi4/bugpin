// fork
import type { EmailTemplate } from '@shared/types';
import { reporterConfirmationHtml } from '../styles.js';

const ru: EmailTemplate = {
  subject: 'Ваш отчёт об ошибке получен: {{report.title}}',
  html: reporterConfirmationHtml({
    headerTitle: 'Отчёт получен',
    intro:
      'Спасибо, что сообщили об ошибке. Наша команда получила ваш отчёт и скоро его рассмотрит.',
    labelStatus: 'Статус:',
    labelPriority: 'Приоритет:',
    labelSubmitted: 'Отправлен:',
    outro: 'Мы пришлём письмо, когда статус вашего отчёта изменится.',
  }),
};

export default ru;
