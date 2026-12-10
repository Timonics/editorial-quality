import { Spinner } from './spinner';

describe('Spinner', () => {
  const originalIsTTY = process.stdout.isTTY;

  afterEach(() => {
    (process.stdout as unknown as { isTTY: boolean }).isTTY = originalIsTTY;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('never writes to stdout when it is not a real TTY (piped/redirected output)', () => {
    (process.stdout as unknown as { isTTY: boolean }).isTTY = false;
    jest.useFakeTimers();
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const spinner = new Spinner('running research...');
    spinner.start();
    jest.advanceTimersByTime(1000);
    spinner.stop();

    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('renders frames on an interval when stdout is a real TTY', () => {
    (process.stdout as unknown as { isTTY: boolean }).isTTY = true;
    jest.useFakeTimers();
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const spinner = new Spinner('running draft...');
    spinner.start();
    jest.advanceTimersByTime(500);
    spinner.stop();

    expect(writeSpy).toHaveBeenCalled();
    expect(writeSpy.mock.calls.some((call) => String(call[0]).includes('running draft...'))).toBe(true);
  });

  it('stops rendering after stop() is called', () => {
    (process.stdout as unknown as { isTTY: boolean }).isTTY = true;
    jest.useFakeTimers();
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const spinner = new Spinner('running score...');
    spinner.start();
    jest.advanceTimersByTime(300);
    spinner.stop();
    const callsAtStop = writeSpy.mock.calls.length;
    jest.advanceTimersByTime(1000);

    expect(writeSpy.mock.calls.length).toBe(callsAtStop);
  });

  it('prints a final message after clearing, when given one', () => {
    (process.stdout as unknown as { isTTY: boolean }).isTTY = true;
    jest.useFakeTimers();
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    const spinner = new Spinner('running personas...');
    spinner.start();
    jest.advanceTimersByTime(200);
    spinner.stop('done.');

    expect(logSpy).toHaveBeenCalledWith('done.');
  });

  it('update() changes the rendered message without throwing when never started (non-TTY)', () => {
    (process.stdout as unknown as { isTTY: boolean }).isTTY = false;
    const spinner = new Spinner('initial');
    expect(() => spinner.update('changed')).not.toThrow();
    expect(() => spinner.stop()).not.toThrow();
  });
});
