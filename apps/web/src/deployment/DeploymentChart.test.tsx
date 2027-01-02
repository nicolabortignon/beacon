import {screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {formatBytes} from '../lib/deployment';
import {samplePoints} from '../test/deploymentFixtures';
import {renderComponent} from '../test/renderComponent';
import {DeploymentChart} from './DeploymentChart';

const MIB = 1024 * 1024;

function renderMemoryChart(points = samplePoints) {
  return renderComponent(
    <DeploymentChart
      title="Memory used"
      range="24h"
      from="2027-01-02T13:55:00Z"
      to="2027-01-02T14:25:00Z"
      stepSeconds={600}
      points={points.map(point => ({at: point.at, value: point.memoryUsedBytes}))}
      kind="bytes"
      format={formatBytes}
    />
  );
}

describe('DeploymentChart', () => {
  it('is a figure named by its caption, summed up in real text', () => {
    renderMemoryChart();

    const figure = screen.getByRole('figure', {name: 'Memory used'});
    expect(
      within(figure).getByText('Latest 150 MiB · lowest 120 MiB · highest 180 MiB')
    ).toBeDefined();
    const chart = within(figure).getByRole('group', {name: 'Memory used, last 24 hours'});
    expect(chart.getAttribute('aria-roledescription')).toBe('chart');
    expect(chart.getAttribute('tabindex')).toBe('0');
    const description = (chart.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map(id => document.getElementById(id)?.textContent)
      .join(' ');
    expect(description).toContain('Latest 150 MiB');
    expect(description).toContain('Use the arrow keys to read each point.');
    // The drawing itself is hidden from screen readers; the text carries it.
    expect(figure.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('reads each point out as the arrow keys move through them', async () => {
    const {user} = renderMemoryChart();
    const chart = screen.getByRole('group', {name: 'Memory used, last 24 hours'});
    const live = document.querySelector('[aria-live="polite"]') as HTMLElement;

    await user.tab();
    expect(document.activeElement).toBe(chart);
    await user.keyboard('{ArrowLeft}');
    // The first press starts from the latest point, so this is the middle one.
    expect(live.textContent).toMatch(/2 Jan.*: 180 MiB$/);
    await user.keyboard('{Home}');
    expect(live.textContent).toMatch(/: 120 MiB$/);
    await user.keyboard('{End}');
    expect(live.textContent).toMatch(/: 150 MiB$/);
    // The tooltip shows the same point (the axis has 0, 100 and 200 MiB).
    expect(chart.textContent).toContain('150 MiB');

    await user.keyboard('{Escape}');
    expect(chart.textContent).not.toContain('150 MiB');
  });

  it('skips points that weren’t measured', async () => {
    const points = [
      {...samplePoints[0]!, memoryUsedBytes: 100 * MIB},
      {...samplePoints[1]!, memoryUsedBytes: null},
      {...samplePoints[2]!, memoryUsedBytes: 300 * MIB}
    ];
    const {user} = renderMemoryChart(points);
    const live = document.querySelector('[aria-live="polite"]') as HTMLElement;

    await user.tab();
    await user.keyboard('{ArrowLeft}');
    expect(live.textContent).toMatch(/: 100 MiB$/);
    expect(screen.getByText('Latest 300 MiB · lowest 100 MiB · highest 300 MiB')).toBeDefined();
  });

  it('says when nothing was measured in the range', () => {
    renderMemoryChart([]);

    const figure = screen.getByRole('figure', {name: 'Memory used'});
    expect(within(figure).getByText('Not measured in the last 24 hours')).toBeDefined();
    expect(within(figure).queryByRole('group')).toBeNull();
  });
});
