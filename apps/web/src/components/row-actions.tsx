import { Button } from '@bpsprovkaltara/design-system';
import { Eye, Pencil, Trash2 } from 'lucide-react';

type Props = {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
};

export function RowActionDetail({ onClick, disabled, label = 'Detail' }: Props) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="h-8 w-8 p-0"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Eye className="h-4 w-4" />
    </Button>
  );
}

export function RowActionEdit({ onClick, disabled, label = 'Edit' }: Props) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="h-8 w-8 p-0"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Pencil className="h-4 w-4" />
    </Button>
  );
}

export function RowActionDelete({ onClick, disabled, label = 'Hapus' }: Props) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="h-8 w-8 p-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Trash2 className="h-4 w-4" />
    </Button>
  );
}
