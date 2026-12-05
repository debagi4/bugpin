// fork
import type { EmailTemplate } from '@shared/types';
import { reporterMessageHtml } from '../styles.js';

const ru: EmailTemplate = {
  subject: 'Сообщение по вашему отчёту об ошибке: {{report.title}}',
  html: reporterMessageHtml({
    headerTitle: 'Сообщение по вашему отчёту',
    intro: '<strong>{{sender.name}}</strong> отправил(а) вам сообщение по вашему отчёту об ошибке.',
  }),
};

export default ru;
