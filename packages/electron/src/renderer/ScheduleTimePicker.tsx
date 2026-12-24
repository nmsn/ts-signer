type DailyTime = { hour: string; minute: string };

const hours = Array.from({ length: 24 }, (_, hour) => formatPart(hour));
const minutes = Array.from({ length: 60 }, (_, minute) => formatPart(minute));

function formatPart(value: number): string {
  return String(value).padStart(2, "0");
}

function dailyTimeOf(schedule: string): DailyTime | undefined {
  const expression = schedule.trim();
  if (/^@(daily|midnight)$/i.test(expression)) return { hour: "00", minute: "00" };

  const fields = expression.split(/\s+/);
  if (fields.length < 5 || fields.length > 7) return;
  if (fields.length > 5 && !/^0+$/.test(fields.shift() ?? "")) return;

  const [minute, hour, ...calendar] = fields;
  if (calendar.some((field) => field !== "*")) return;
  if (!/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute)) return;
  if (Number(hour) > 23 || Number(minute) > 59) return;

  return { hour: formatPart(Number(hour)), minute: formatPart(Number(minute)) };
}

export function ScheduleTimePicker({ schedule, onChange, disabled }: {
  schedule: string;
  onChange: (schedule: string) => void;
  disabled?: boolean;
}) {
  const time = dailyTimeOf(schedule);

  function selectTime(hour: string, minute: string) {
    onChange(`${Number(minute)} ${Number(hour)} * * *`);
  }

  return (
    <div className="schedule-time-field" role="group" aria-labelledby="schedule-time-label">
      <span id="schedule-time-label">签到时间</span>
      {time ? (
        <div className="schedule-time-controls">
          <span>每天</span>
          <select
            aria-label="签到小时"
            value={time.hour}
            disabled={disabled}
            onChange={(event) => selectTime(event.currentTarget.value, time.minute)}
          >
            {hours.map((hour) => <option key={hour}>{hour}</option>)}
          </select>
          <span aria-hidden="true">时</span>
          <select
            aria-label="签到分钟"
            value={time.minute}
            disabled={disabled}
            onChange={(event) => selectTime(time.hour, event.currentTarget.value)}
          >
            {minutes.map((minute) => <option key={minute}>{minute}</option>)}
          </select>
          <span aria-hidden="true">分</span>
        </div>
      ) : (
        <div className="schedule-time-controls">
          <span>当前使用自定义计划</span>
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => selectTime("08", "00")}>
            改为每天定时
          </button>
        </div>
      )}
    </div>
  );
}
