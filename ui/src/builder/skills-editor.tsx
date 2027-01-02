import type { DragEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from "lucide-react";
import { S } from "../../../src/strings";
import { Hint } from "../shared";
import { Button } from "../components/ui/button";
import { SKILLS, type SkillId } from "../../../src/agents/agent-data.js";

const SKILL_DRAG_TYPE = "application/x-loom-skill";

export function SkillsEditor({
  skills,
  onChange,
}: {
  skills: SkillId[];
  onChange: (skills: SkillId[]) => void;
}) {
  const available = SKILLS.filter((id) => !skills.includes(id));
  function add(id: SkillId, before?: SkillId) {
    if (id === before) return;
    const next = skills.filter((skill) => skill !== id);
    const index = before ? next.indexOf(before) : next.length;
    next.splice(index, 0, id);
    onChange(next);
  }
  function remove(id: SkillId) {
    onChange(skills.filter((skill) => skill !== id));
  }
  function drop(event: DragEvent, attached: boolean, before?: SkillId) {
    event.preventDefault();
    event.stopPropagation();
    const id = event.dataTransfer.getData(SKILL_DRAG_TYPE);
    if (!SKILLS.some((skill) => skill === id)) return;
    if (attached) add(id as SkillId, before);
    else remove(id as SkillId);
  }
  function move(id: SkillId, offset: number) {
    const next = [...skills];
    const index = next.indexOf(id);
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next);
  }
  function skillRow(id: SkillId, attached: boolean, index: number) {
    return (
      <li
        key={id}
        className="skill-card"
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(SKILL_DRAG_TYPE, id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => drop(event, attached, attached ? id : undefined)}
      >
        <GripVertical aria-hidden="true" className="drag-grip" />
        <div className="skill-body">
          <strong>{S.skills.names[id]}</strong>
          <Hint>{S.skills.descriptions[id]}</Hint>
          <div className="button-row">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => (attached ? remove(id) : add(id))}
            >
              {attached ? <X aria-hidden="true" /> : <Plus aria-hidden="true" />}
              {attached ? S.skills.remove : S.skills.add}
            </Button>
            {attached && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={S.skills.up}
                  disabled={index === 0}
                  onClick={() => move(id, -1)}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={S.skills.down}
                  disabled={index === skills.length - 1}
                  onClick={() => move(id, 1)}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
              </>
            )}
          </div>
        </div>
      </li>
    );
  }
  return (
    <div className="form">
      <Hint>{S.skills.hint}</Hint>
      <Hint>{S.skills.orderHint}</Hint>
      <div className="skills-columns">
        <section
          className="skill-column"
          aria-labelledby="available-skills"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => drop(event, false)}
        >
          <h3 id="available-skills">{S.skills.available}</h3>
          {available.length ? (
            <ul className="skill-list">
              {available.map((id, index) => skillRow(id, false, index))}
            </ul>
          ) : (
            <Hint>{S.skills.allAdded}</Hint>
          )}
        </section>
        <section
          className="skill-column"
          aria-labelledby="attached-skills"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => drop(event, true)}
        >
          <h3 id="attached-skills">{S.skills.attached}</h3>
          {skills.length ? (
            <ol className="skill-list">{skills.map((id, index) => skillRow(id, true, index))}</ol>
          ) : (
            <Hint>{S.skills.empty}</Hint>
          )}
        </section>
      </div>
    </div>
  );
}
