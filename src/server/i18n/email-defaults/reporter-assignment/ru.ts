// fork
import type { EmailTemplate } from '@shared/types';
import { reporterAssignmentHtml } from '../styles.js';

const ru: EmailTemplate = {
  subject: '[{{project.name}}] Изменён исполнитель отчёта: {{report.title}}',
  html: reporterAssignmentHtml({
    headerTitle: 'Изменён исполнитель',
    introWithPrevious:
      'Ваш отчёт передан от <strong>{{previousAssigneeName}}</strong> к <strong>{{assignee.name}}</strong>.',
    introWithoutPrevious: 'Ваш отчёт назначен на <strong>{{assignee.name}}</strong>.',
    labelProject: 'Проект:',
    labelReport: 'Отчёт:',
    labelStatus: 'Статус:',
    ctaViewReport: 'Открыть отчёт',
    outro: 'Спасибо за ваш отчёт. Мы будем сообщать вам обо всех изменениях.',
  }),
};

export default ru;
