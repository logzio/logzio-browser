import { ActionLogRecordProcessor } from '@src/openTelemetry/processors/ActionRequestSpanProcessor';
import { LogzioUserInteractionInstrumentation } from '@src/instrumentation/UserInteractions';

const record = (attributes: Record<string, unknown> = {}) => ({
  attributes,
  setAttribute(key: string, value: unknown) {
    this.attributes[key] = value;
  },
});

describe('ActionLogRecordProcessor', () => {
  afterEach(() => jest.restoreAllMocks());

  it('stamps logs written during a click with its action_id and action_name', () => {
    jest
      .spyOn(LogzioUserInteractionInstrumentation, 'currentAction')
      .mockReturnValue({ id: 'abc', name: 'click on "Save"' });
    const r = record();
    new ActionLogRecordProcessor().onEmit(r as any);
    expect(r.attributes).toEqual({ action_id: 'abc', action_name: 'click on "Save"' });
  });

  it('does not overwrite an action_id already on the record', () => {
    jest
      .spyOn(LogzioUserInteractionInstrumentation, 'currentAction')
      .mockReturnValue({ id: 'new', name: 'click' });
    const r = record({ action_id: 'original' });
    new ActionLogRecordProcessor().onEmit(r as any);
    expect(r.attributes).toEqual({ action_id: 'original' });
  });

  it('never throws into the logger', () => {
    jest.spyOn(LogzioUserInteractionInstrumentation, 'currentAction').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => new ActionLogRecordProcessor().onEmit(record() as any)).not.toThrow();
  });

  it('leaves logs alone when no click is open', () => {
    jest.spyOn(LogzioUserInteractionInstrumentation, 'currentAction').mockReturnValue(undefined);
    const r = record();
    new ActionLogRecordProcessor().onEmit(r as any);
    expect(r.attributes).toEqual({});
  });
});
