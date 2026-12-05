// fork: kanban view of the Reports page. One column per status; dragging a card to another
// column changes the report status through PATCH /reports/:id (which also syncs GitHub).
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueries, useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { LayoutGrid, List } from 'lucide-react';
import { toast } from 'sonner';
import { api, getApiErrorMessage } from '../api/client';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { Avatar, AvatarFallback, AvatarImage } from '../components/ui/avatar';
import { Spinner } from '../components/ui/spinner';
import { cn } from '../lib/utils';
import type { Report, ReportStatus } from '@shared/types';

export type ReportsView = 'list' | 'board';

const VIEW_STORAGE_KEY = 'bugpin.reportsView';

function readStoredView(): ReportsView {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'board' ? 'board' : 'list';
  } catch {
    return 'list';
  }
}

/** Reports page view mode, remembered across visits. */
export function useReportsView(): [ReportsView, (view: ReportsView) => void] {
  const [view, setView] = useState<ReportsView>(readStoredView);
  const update = (next: ReportsView) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Storage unavailable (private mode): keep the choice for this visit only.
    }
  };
  return [view, update];
}

export function ReportsViewToggle({
  view,
  onChange,
}: {
  view: ReportsView;
  onChange: (view: ReportsView) => void;
}) {
  return (
    // sm:ml-auto pushes the toggle next to the header's action button.
    <div
      className="inline-flex self-start rounded-md border p-0.5 sm:ml-auto sm:self-auto"
      role="group"
      aria-label="Reports view"
    >
      <Button
        variant={view === 'list' ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={view === 'list'}
        onClick={() => onChange('list')}
      >
        <List className="h-4 w-4 mr-1" />
        List
      </Button>
      <Button
        variant={view === 'board' ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={view === 'board'}
        onClick={() => onChange('board')}
      >
        <LayoutGrid className="h-4 w-4 mr-1" />
        Board
      </Button>
    </div>
  );
}

const COLUMNS: { status: ReportStatus; label: string }[] = [
  { status: 'open', label: 'Open' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'resolved', label: 'Resolved' },
  { status: 'closed', label: 'Closed' },
];

// Server-side maximum page size for GET /reports.
const COLUMN_LIMIT = 100;

export interface ReportsBoardFilters {
  status: string;
  priority: string;
  projectId: string;
  assignedTo: string;
  source: string;
  search: string;
}

interface ReportsPage {
  data: Report[];
  total: number;
}

export function ReportsBoard({
  filters,
  canManage,
}: {
  filters: ReportsBoardFilters;
  canManage: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [activeReport, setActiveReport] = useState<Report | null>(null);

  const selectedStatuses = filters.status ? filters.status.split(',') : null;
  const columns = selectedStatuses
    ? COLUMNS.filter((column) => selectedStatuses.includes(column.status))
    : COLUMNS;

  // Starts with 'reports' so every existing invalidation of the list also refreshes the board.
  const columnKey = (status: ReportStatus): QueryKey => [
    'reports',
    { board: status, ...filters, status: undefined },
  ];

  const queries = useQueries({
    queries: columns.map((column) => ({
      queryKey: columnKey(column.status),
      queryFn: async (): Promise<ReportsPage> => {
        const params: Record<string, string> = {
          status: column.status,
          limit: String(COLUMN_LIMIT),
          sortBy: 'updatedAt',
        };
        for (const key of ['priority', 'projectId', 'assignedTo', 'source', 'search'] as const) {
          if (filters[key]) params[key] = filters[key];
        }
        const response = await api.get('/reports', { params });
        return response.data;
      },
    })),
  });

  const moveMutation = useMutation({
    mutationFn: async ({ report, to }: { report: Report; to: ReportStatus }) => {
      await api.patch(`/reports/${report.id}`, { status: to });
    },
    onMutate: async ({ report, to }) => {
      const fromKey = columnKey(report.status);
      const toKey = columnKey(to);
      await queryClient.cancelQueries({ queryKey: ['reports'] });
      const previous = [
        [fromKey, queryClient.getQueryData<ReportsPage>(fromKey)],
        [toKey, queryClient.getQueryData<ReportsPage>(toKey)],
      ] as const;
      queryClient.setQueryData<ReportsPage>(fromKey, (page) =>
        page ? { data: page.data.filter((r) => r.id !== report.id), total: page.total - 1 } : page
      );
      queryClient.setQueryData<ReportsPage>(toKey, (page) =>
        page ? { data: [{ ...report, status: to }, ...page.data], total: page.total + 1 } : page
      );
      return { previous };
    },
    onError: (error, _vars, context) => {
      for (const [key, data] of context?.previous ?? []) queryClient.setQueryData(key, data);
      toast.error(getApiErrorMessage(error, 'Failed to update status'));
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['recent-reports'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
    },
  });

  const sensors = useSensors(
    // A short distance keeps plain clicks working as "open report".
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor)
  );

  const handleDragStart = (event: DragStartEvent) => {
    setActiveReport((event.active.data.current?.report as Report | undefined) ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveReport(null);
    const report = event.active.data.current?.report as Report | undefined;
    const to = event.over?.id as ReportStatus | undefined;
    if (!report || !to || to === report.status) return;
    moveMutation.mutate({ report, to });
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveReport(null)}
    >
      <div className="flex gap-4 overflow-x-auto pb-2">
        {columns.map((column, index) => (
          <BoardColumn
            key={column.status}
            status={column.status}
            label={column.label}
            page={queries[index]?.data}
            isLoading={queries[index]?.isLoading ?? true}
            canManage={canManage}
            onOpen={(report) => navigate(`/reports/${report.id}`)}
          />
        ))}
      </div>
      <DragOverlay>
        {activeReport ? <BoardCard report={activeReport} dragging /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function BoardColumn({
  status,
  label,
  page,
  isLoading,
  canManage,
  onOpen,
}: {
  status: ReportStatus;
  label: string;
  page: ReportsPage | undefined;
  isLoading: boolean;
  canManage: boolean;
  onOpen: (report: Report) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const reports = page?.data ?? [];
  const hidden = (page?.total ?? 0) - reports.length;

  return (
    <section
      ref={setNodeRef}
      aria-label={label}
      className={cn(
        'flex w-72 shrink-0 flex-col rounded-lg border bg-muted/40 md:w-auto md:min-w-64 md:flex-1',
        isOver && 'ring-2 ring-primary'
      )}
    >
      <header className="flex items-center justify-between px-3 py-2">
        <Badge variant="outline" className={`status-${status}`}>
          {label}
        </Badge>
        <span className="text-sm text-muted-foreground">{page?.total ?? 0}</span>
      </header>
      <div className="flex min-h-24 flex-col gap-2 px-2 pb-2">
        {isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner className="text-primary" />
          </div>
        ) : (
          reports.map((report) => (
            <DraggableCard
              key={report.id}
              report={report}
              disabled={!canManage || !!report.licenseLocked}
              onOpen={onOpen}
            />
          ))
        )}
        {hidden > 0 && (
          <p className="px-1 text-xs text-muted-foreground">
            +{hidden} more — narrow the filters or use the list view
          </p>
        )}
      </div>
    </section>
  );
}

function DraggableCard({
  report,
  disabled,
  onOpen,
}: {
  report: Report;
  disabled: boolean;
  onOpen: (report: Report) => void;
}) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: report.id,
    data: { report },
    disabled,
  });

  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      aria-roledescription={disabled ? undefined : 'draggable report'}
      onClick={() => onOpen(report)}
      onKeyDown={(event) => {
        // Space/Enter start a keyboard drag when draggable; otherwise Enter opens the report.
        listeners?.onKeyDown?.(event);
        if (disabled && event.key === 'Enter') onOpen(report);
      }}
      className={cn(
        'rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isDragging && 'opacity-40'
      )}
    >
      <BoardCard report={report} />
    </div>
  );
}

function BoardCard({ report, dragging = false }: { report: Report; dragging?: boolean }) {
  return (
    <Card className={cn('cursor-pointer hover:bg-muted/50', dragging && 'shadow-lg rotate-1')}>
      <CardContent className="space-y-2 p-3">
        <p className="line-clamp-3 text-sm font-medium">{report.title}</p>
        {report.licenseLocked && (
          <p className="text-xs text-muted-foreground">Read-only · License limit</p>
        )}
        <div className="flex items-center gap-2">
          <Badge variant="outline" className={`priority-${report.priority} uppercase text-xs`}>
            {report.priority}
          </Badge>
          <span className="truncate text-xs text-muted-foreground">
            {report.projectName || 'Unknown'}
          </span>
          {report.githubIssueNumber && (
            <span className="text-xs text-muted-foreground">#{report.githubIssueNumber}</span>
          )}
          {report.assignee && (
            <Avatar className="ml-auto h-6 w-6 shrink-0" title={report.assignee.name}>
              {report.assignee.avatarUrl ? (
                <AvatarImage src={report.assignee.avatarUrl} alt={report.assignee.name} />
              ) : null}
              <AvatarFallback className="bg-bugpin-primary-100 text-bugpin-primary-700 dark:bg-bugpin-primary-900 dark:text-bugpin-primary-300 text-[10px]">
                {initials(report.assignee.name)}
              </AvatarFallback>
            </Avatar>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function initials(name: string): string {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  );
}
