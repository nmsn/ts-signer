import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.js";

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
          <TimePartSelect
            label="签到小时"
            value={time.hour}
            options={hours}
            disabled={disabled}
            onChange={(hour) => selectTime(hour, time.minute)}
          />
          <span aria-hidden="true">时</span>
          <TimePartSelect
            label="签到分钟"
            value={time.minute}
            options={minutes}
            disabled={disabled}
            onChange={(minute) => selectTime(time.hour, minute)}
          />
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

function TimePartSelect({ label, value, options, onChange, disabled }: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} size="sm" className="min-w-16 px-2 text-xs tabular-nums data-[size=sm]:h-[30px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-h-64 min-w-(--radix-select-trigger-width)">
        {options.map((option) => (
          <SelectItem key={option} value={option} className="text-xs tabular-nums">
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
