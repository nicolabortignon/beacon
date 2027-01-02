import {
  DEFAULT_DEPLOYMENT_RANGE,
  DEPLOYMENT_RANGES,
  type DeploymentPoint,
  type DeploymentRange,
  type DeploymentStats,
  isDeploymentRange
} from '@beacon/core';
import {
  Button,
  Cell,
  Column,
  Content,
  Heading,
  InlineAlert,
  LabeledValue,
  Meter,
  Picker,
  PickerItem,
  ProgressCircle,
  Row,
  SegmentedControl,
  SegmentedControlItem,
  TableBody,
  TableHeader,
  TableView
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type ReactElement, useState} from 'react';
import {PageLayout, PageSection} from '../app/PageLayout';
import {DeploymentChart} from '../deployment/DeploymentChart';
import type {ValueKind} from '../deployment/chartScale';
import {
  deploymentQuery,
  formatBytes,
  formatClock,
  formatCores,
  formatCount,
  formatPercent,
  formatPointTime,
  formatUptime,
  meterVariant,
  NOT_AVAILABLE,
  RANGE_LABELS
} from '../lib/deployment';
import {errorMessage} from '../lib/errors';
import {formatDateTime} from '../lib/format';
import {measure} from '../ui/layout' with {type: 'macro'};
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {tableHeight} from '../ui/table';
import {useMediaQuery} from '../ui/useMediaQuery';

/** Where the five ranges fit side by side; narrower screens choose from a picker. */
const RANGES_FIT = '(min-width: 640px)';

// Values: Geist Mono at a fixed 12px, Beacon's type for values.
const value = style({...metaFont(), color: 'body'});
const meta = style({...metaFont(), color: 'gray-700', margin: 0});
const note = style({font: 'body-sm', color: 'body', margin: 0, ...measure()});

const details = style({
  display: 'grid',
  gridTemplateColumns: {default: ['1fr'], sm: ['1fr', '1fr'], lg: ['1fr', '1fr', '1fr', '1fr']},
  gap: 16
});

const meters = style({
  display: 'grid',
  gridTemplateColumns: {default: ['1fr'], md: ['1fr', '1fr']},
  gap: 24
});

// One row of controls above everything they scope, wrapping when narrow.
const controls = style({display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'end'});

const charts = style<{isStale?: boolean}>({
  display: 'grid',
  gridTemplateColumns: {default: ['minmax(0, 1fr)'], lg: ['minmax(0, 1fr)', 'minmax(0, 1fr)']},
  gap: 32,
  // A new range keeps the last one's charts, faded, until it arrives: no jump, no flash.
  opacity: {default: 1, isStale: 0.6}
});

const loading = style({display: 'flex', alignItems: 'center', gap: 12, font: 'body'});

/** A value for a `LabeledValue`: in Beacon's value type, or "Not available here". */
function shown(text: string | null): ReactElement {
  return <span className={value}>{text ?? NOT_AVAILABLE}</span>;
}

function bytesOr(bytes: number | null): string | null {
  return bytes === null ? null : formatBytes(bytes);
}

function countOr(count: number | null): string | null {
  return count === null ? null : formatCount(count);
}

/** The figures the charts and the table show, in order. */
const SERIES: readonly {
  key: keyof Omit<DeploymentPoint, 'at'>;
  title: string;
  column: string;
  kind: ValueKind;
}[] = [
  {key: 'memoryUsedBytes', title: 'Memory used', column: 'Memory', kind: 'bytes'},
  {key: 'cpuPercent', title: 'CPU', column: 'CPU', kind: 'percent'},
  {key: 'databaseBytes', title: 'Database size', column: 'Database', kind: 'bytes'},
  {key: 'mediaBytes', title: 'Media stored', column: 'Media', kind: 'bytes'},
  {
    key: 'volumeFreeBytes',
    title: 'Free space on the media volume',
    column: 'Free space',
    kind: 'bytes'
  },
  {
    key: 'realtimeConnections',
    title: 'Realtime connections',
    column: 'Realtime connections',
    kind: 'count'
  }
];

function formatKind(kind: ValueKind): (value: number) => string {
  if (kind === 'bytes') return formatBytes;
  if (kind === 'percent') return formatPercent;
  return formatCount;
}

/**
 * The Current deployment page (Nunki), for owners and admins (Admin's layout turns everyone else
 * away): what's running, what the server uses and stores, how much is in Beacon, and how those
 * have changed. It asks again every 30 seconds while the tab is visible.
 */
export function AdminDeploymentPage() {
  const search = useSearch({from: '/shell/admin/deployment'});
  const navigate = useNavigate({from: '/admin/deployment'});
  const range: DeploymentRange = search.range ?? DEFAULT_DEPLOYMENT_RANGE;
  const stats = useQuery(deploymentQuery(range));

  function chooseRange(key: unknown) {
    if (!isDeploymentRange(key) || key === range) return;
    void navigate({
      search: key === DEFAULT_DEPLOYMENT_RANGE ? {} : {range: key},
      replace: true
    });
  }

  const data = stats.data;
  return (
    <PageLayout
      title="Current deployment"
      description="What’s running, what the server uses and stores, and how that has changed. This page updates every 30 seconds while it’s open."
      actions={
        data && <p className={meta}>Last updated {formatClock(stats.dataUpdatedAt)}</p>
      }>
      {stats.isError && (
        <InlineAlert variant="negative">
          <Heading>Couldn’t load the current deployment</Heading>
          <Content>
            <p className={note}>
              {errorMessage(stats.error, {
                forbidden: 'Only owners and admins can see the current deployment.'
              })}
            </p>
            {!data && (
              <Button variant="secondary" onPress={() => void stats.refetch()}>
                Try again
              </Button>
            )}
          </Content>
        </InlineAlert>
      )}
      {!data && stats.isPending && (
        <div className={loading} role="status">
          <ProgressCircle isIndeterminate size="S" aria-label="Loading" />
          Loading the current deployment…
        </div>
      )}
      {data && (
        <>
          <Release stats={data} />
          <Server stats={data} />
          <Storage stats={data} />
          <Activity stats={data} />
          <OverTime
            stats={data}
            range={range}
            isStale={stats.isPlaceholderData}
            onRangeChange={chooseRange}
          />
        </>
      )}
    </PageLayout>
  );
}

function Release({stats}: {stats: DeploymentStats}) {
  const {release} = stats;
  return (
    <PageSection heading="Release">
      <div className={details}>
        <LabeledValue label="Version" value={shown(release.version)} />
        <LabeledValue label="Commit" value={shown(release.commit.trim().slice(0, 7) || null)} />
        <LabeledValue
          label="Deployed"
          value={shown(
            release.deployedAt ? formatDateTime(release.deployedAt) : 'Not recorded yet'
          )}
        />
        <LabeledValue
          label="Running for"
          value={shown(
            `${formatUptime(release.uptimeSeconds)}, since ${formatDateTime(release.startedAt)}`
          )}
        />
      </div>
    </PageSection>
  );
}

function Server({stats}: {stats: DeploymentStats}) {
  const {server} = stats;
  const memoryMax = server.memoryLimitBytes ?? server.machineMemoryBytes;
  const memory = server.memoryUsedBytes;
  const cpu = server.cpuPercent;
  return (
    <PageSection
      heading="Server"
      description={
        server.scope === 'container'
          ? 'Memory and CPU cover Beacon’s container: the server and the workers that read images.'
          : 'Memory and CPU cover the server process alone: this server can’t read its container’s figures.'
      }>
      <div className={meters}>
        {memory !== null && memoryMax !== null ? (
          <Meter
            label="Memory"
            value={Math.min(memory, memoryMax)}
            maxValue={memoryMax}
            variant={meterVariant(memory / memoryMax)}
            valueLabel={
              server.memoryLimitBytes !== null
                ? `${formatBytes(memory)} of ${formatBytes(memoryMax)}`
                : `${formatBytes(memory)} of ${formatBytes(memoryMax)} on this machine ` +
                  '(no limit set)'
            }
            styles={style({width: 'full'})}
          />
        ) : (
          <LabeledValue label="Memory" value={shown(bytesOr(memory))} />
        )}
        {cpu !== null && server.cpuCores !== null ? (
          <Meter
            label="CPU"
            value={Math.min(cpu, 100)}
            maxValue={100}
            variant={meterVariant(cpu / 100)}
            valueLabel={`${formatPercent(cpu)} of ${formatCores(server.cpuCores)}`}
            styles={style({width: 'full'})}
          />
        ) : (
          <LabeledValue
            label="CPU"
            value={shown(server.cpuCores !== null ? 'Measuring, ready in a few seconds' : null)}
          />
        )}
      </div>
      <div className={details}>
        <LabeledValue
          label="Server process memory"
          value={shown(bytesOr(server.processMemoryBytes))}
        />
        <LabeledValue label="Threads" value={shown(countOr(server.threads))} />
        <LabeledValue
          label="Realtime connections"
          value={shown(formatCount(server.realtimeConnections))}
        />
        <LabeledValue
          label="Database connections"
          value={shown(formatCount(server.databaseConnections))}
        />
      </div>
    </PageSection>
  );
}

function Storage({stats}: {stats: DeploymentStats}) {
  const {disk} = stats;
  const free = disk.volumeFreeBytes;
  const total = disk.volumeTotalBytes;
  const media =
    disk.mediaBytes === null
      ? null
      : `${formatBytes(disk.mediaBytes)} in ${
          disk.mediaFiles === null
            ? 'an unknown number of files'
            : `${formatCount(disk.mediaFiles)} ${disk.mediaFiles === 1 ? 'file' : 'files'}`
        }`;
  return (
    <PageSection heading="Storage">
      {free !== null && total !== null && total > 0 && (
        <Meter
          label="Media volume"
          value={Math.max(total - free, 0)}
          maxValue={total}
          variant={meterVariant((total - free) / total)}
          valueLabel={`${formatBytes(free)} free of ${formatBytes(total)}`}
          styles={style({width: 'full', maxWidth: 480})}
        />
      )}
      <div className={details}>
        <LabeledValue label="Database" value={shown(bytesOr(disk.databaseBytes))} />
        <LabeledValue label="Media stored" value={shown(media)} />
        <LabeledValue label="Free space on the media volume" value={shown(bytesOr(free))} />
        <LabeledValue label="Media volume size" value={shown(bytesOr(total))} />
      </div>
      <p className={note}>
        Media stored adds up the sizes of the photos and files stored, without the smaller copies
        made of images. It isn’t the disk space they take: a file stored once for several people,
        as sample people’s photos are, counts once for each of them.
      </p>
    </PageSection>
  );
}

function Activity({stats}: {stats: DeploymentStats}) {
  const {activity} = stats;
  const about = (count: number | null) => (count === null ? null : `About ${formatCount(count)}`);
  return (
    <PageSection
      heading="In Beacon"
      description="Posts and chat messages are the database’s own estimates, which include deleted posts until they’re cleared.">
      <div className={details}>
        <LabeledValue label="Active people" value={shown(countOr(activity.peopleActive))} />
        <LabeledValue label="People in total" value={shown(countOr(activity.peopleTotal))} />
        <LabeledValue label="Groups" value={shown(countOr(activity.groups))} />
        <LabeledValue label="Posts" value={shown(about(activity.posts))} />
        <LabeledValue label="Chat messages" value={shown(about(activity.messages))} />
      </div>
    </PageSection>
  );
}

type View = 'charts' | 'table';

function OverTime({
  stats,
  range,
  isStale,
  onRangeChange
}: {
  stats: DeploymentStats;
  range: DeploymentRange;
  isStale: boolean;
  onRangeChange: (key: unknown) => void;
}) {
  const [view, setView] = useState<View>('charts');
  const rangesFit = useMediaQuery(RANGES_FIT, true);
  const {series} = stats;
  return (
    <PageSection
      heading="Over time"
      description={
        series.range === '1h' || series.range === '24h'
          ? 'Measured every minute.'
          : 'Measured every minute and kept as hourly averages; these end at the last full hour.'
      }>
      <div className={controls}>
        {rangesFit ? (
          <SegmentedControl
            aria-label="Range"
            selectedKey={range}
            onSelectionChange={onRangeChange}>
            {DEPLOYMENT_RANGES.map(option => (
              <SegmentedControlItem key={option} id={option}>
                {RANGE_LABELS[option]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : (
          <Picker label="Range" selectedKey={range} onSelectionChange={onRangeChange}>
            {DEPLOYMENT_RANGES.map(option => (
              <PickerItem key={option} id={option}>
                {RANGE_LABELS[option]}
              </PickerItem>
            ))}
          </Picker>
        )}
        <SegmentedControl
          aria-label="Show as"
          selectedKey={view}
          onSelectionChange={key => setView(key === 'table' ? 'table' : 'charts')}>
          <SegmentedControlItem id="charts">Charts</SegmentedControlItem>
          <SegmentedControlItem id="table">Table</SegmentedControlItem>
        </SegmentedControl>
      </div>
      {view === 'charts' ? (
        <div className={charts({isStale})}>
          {SERIES.map(({key, title, kind}) => (
            <DeploymentChart
              key={key}
              title={title}
              range={series.range}
              from={series.from}
              to={series.to}
              stepSeconds={series.stepSeconds}
              points={series.points.map(point => ({at: point.at, value: point[key]}))}
              kind={kind}
              format={formatKind(kind)}
            />
          ))}
        </div>
      ) : (
        <SeriesTable stats={stats} />
      )}
    </PageSection>
  );
}

/** The table's columns: the time, then each figure the charts show. */
const COLUMNS = [
  {id: 'at', name: 'Time', kind: null},
  ...SERIES.map(({key, column, kind}) => ({id: key, name: column, kind}))
] as const;

/** Every point of the range, newest first: the charts' full alternative. */
function SeriesTable({stats}: {stats: DeploymentStats}) {
  const {series} = stats;
  const span = RANGE_LABELS[series.range].toLowerCase();
  const rows = [...series.points].reverse().map(point => ({...point, id: point.at}));
  return (
    <TableView
      aria-label={`Measurements over the last ${span}`}
      styles={tableHeight(rows.length)}
      density="compact"
      overflowMode="wrap">
      <TableHeader columns={COLUMNS}>
        {column => (
          <Column
            id={column.id}
            isRowHeader={column.id === 'at'}
            align={column.kind ? 'end' : 'start'}>
            {column.name}
          </Column>
        )}
      </TableHeader>
      <TableBody items={rows} renderEmptyState={() => `Nothing measured in the last ${span}`}>
        {point => (
          <Row id={point.id} columns={COLUMNS}>
            {column => {
              if (column.id === 'at') return <Cell>{formatPointTime(point.at, series.range)}</Cell>;
              const figure = point[column.id];
              return <Cell>{figure === null ? '–' : formatKind(column.kind)(figure)}</Cell>;
            }}
          </Row>
        )}
      </TableBody>
    </TableView>
  );
}
