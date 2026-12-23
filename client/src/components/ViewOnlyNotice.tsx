import { Eye } from "lucide-react";

export function ViewOnlyNotice({ onTake }: { onTake: () => void }) {
  return (
    <div className="session-notice" role="status">
      <Eye size={16} />
      <span>다른 사용자가 제어하고 있어 보기만 할 수 있습니다</span>
      <button type="button" onClick={onTake}>
        제어 가져오기
      </button>
    </div>
  );
}
