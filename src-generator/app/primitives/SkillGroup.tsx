import React from 'react';
import { SkillCategory } from '../types/portfolio';
import { item, mark, markLine } from '../lib/mark';

interface SkillGroupProps {
  skill: SkillCategory;
  className?: string;
  categoryClassName?: string;
  itemClassName?: string;
}

export function SkillGroup({ skill, className, categoryClassName, itemClassName }: SkillGroupProps) {
  const category = mark(skill, 'category');
  return (
    <div className={className} {...item(skill)}>
      {category && <h3 className={categoryClassName}>{category}</h3>}
      <div>
        {(skill.items ?? []).map((name, idx) => (
          <span key={idx} className={itemClassName}>{markLine(skill, 'items', idx, name)}</span>
        ))}
      </div>
    </div>
  );
}
