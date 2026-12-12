// A React effect runs after a render. Never expose the previous owner's task
// state during the render in which the session is removed or replaced.
export function sessionOwnedValue<T>(current:object|undefined, owner:object|undefined, value:T|null):T|null {
 return current && current===owner ? value : null;
}

// Alert callbacks and rejected promises can arrive after React has rendered a
// different session but before the previous effect has finished cleaning up.
export function taskActionCurrent(currentSession:object|undefined,currentController:object|null,originalSession:object|undefined,originalController:object|null,sessionStillCurrent:boolean){
 return sessionStillCurrent&&!!originalSession&&!!originalController&&currentSession===originalSession&&currentController===originalController;
}
