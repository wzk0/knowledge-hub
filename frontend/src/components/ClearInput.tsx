import { Button } from '@usememos/ui';
import { CircleX } from 'lucide-react';

export default function ClearInput({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <Button type="button" className="clear-input" variant="ghost" icon={<CircleX />}
      aria-label={label} title={label} onMouseDown={event => event.preventDefault()} onClick={onClear} />
  );
}
