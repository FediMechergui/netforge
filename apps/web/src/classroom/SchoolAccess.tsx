import { useEffect, useRef, type MouseEvent } from 'react';
import { navigateClassroom } from './navigation';
import './classroom.css';

/** The public simulator never asks for an account or reads classroom invitations. */
export default function SchoolAccess() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);

  function back(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigateClassroom(false);
  }

  return <div className="school-shell">
    <header className="school-bar"><a href="/" onClick={back}>NetForge / Learning</a></header>
    <main className="school-main" style={{ maxWidth: '48rem' }}>
      <h1 ref={heading} tabIndex={-1}>Join your school classroom</h1>
      <p>Open the classroom link your teacher gave you or launch NetForge from your school’s learning portal.
        Sign in there to see assignments, work with classmates and submit your labs.</p>
      <p>If you need a link, ask your teacher for your school’s NetForge address.
        Your school manages your account and grades on its own server.</p>
      <h2>Practice on your own</h2>
      <p>On this public site, you can open courses, run the simulator and check your work without an account.
        Practice here won’t submit an assignment to your school.</p>
      <a className="btn btn-primary" href="/" onClick={back}>Return to courses and the simulator</a>
    </main>
  </div>;
}
