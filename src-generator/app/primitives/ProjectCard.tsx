import React from 'react';
import { Project } from '../types/portfolio';
import { ExternalLink } from './ExternalLink';
import { item, mark, markLine } from '../lib/mark';

interface ProjectCardProps {
  project: Project;
  className?: string;
  nameClassName?: string;
  techClassName?: string;
  linkClassName?: string;
}

export function ProjectCard({ project, className, nameClassName, techClassName, linkClassName }: ProjectCardProps) {
  const role = mark(project, 'role');
  const description = mark(project, 'description');
  return (
    <div className={className} {...item(project)}>
      <h3 className={nameClassName}>{mark(project, 'name')}</h3>
      {role && <p>{role}</p>}
      {description && <p>{description}</p>}
      {project.technologies && project.technologies.length > 0 && (
        <div>
          {project.technologies.map((tech, idx) => (
            <span key={idx} className={techClassName}>{markLine(project, 'technologies', idx, tech)}</span>
          ))}
        </div>
      )}
      {project.outcomes && project.outcomes.length > 0 && (
        <ul>
          {project.outcomes.map((outcome, idx) => (
            <li key={idx}>{markLine(project, 'outcomes', idx, outcome)}</li>
          ))}
        </ul>
      )}
      {project.url && (
        <ExternalLink href={project.url} className={linkClassName}>
          View Project
        </ExternalLink>
      )}
    </div>
  );
}
