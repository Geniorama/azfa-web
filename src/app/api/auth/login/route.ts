import { NextRequest, NextResponse } from 'next/server'
import { fetchStrapiMe } from '@/lib/strapiMe'
import { setAuthCookie } from '@/lib/authCookie'

const STRAPI_URL = process.env.NEXT_PUBLIC_STRAPI_URL

// Traduce la respuesta de error de Strapi al mensaje que ve el afiliado.
// Un fallo de credenciales no debe presentarse como un fallo de conexión.
function loginError(strapiStatus: number, body: string) {
  if (strapiStatus === 429) {
    return { error: 'Demasiados intentos. Espere un minuto e intente de nuevo.', status: 429 }
  }

  if (strapiStatus === 400) {
    if (body.includes('Invalid identifier or password')) {
      return { error: 'Correo o contraseña incorrectos', status: 401 }
    }
    if (body.includes('not confirmed')) {
      return { error: 'Su cuenta no ha sido confirmada. Revise su correo electrónico.', status: 403 }
    }
    if (body.includes('blocked')) {
      return { error: 'Su cuenta ha sido bloqueada. Contacte al administrador.', status: 403 }
    }
  }

  return { error: 'Error de conexión con el servidor de autenticación', status: 500 }
}

export async function POST(request: NextRequest) {
  try {
    const { email, password } = await request.json()

    if (!email || !password) {
      return NextResponse.json(
        { error: 'Email y contraseña son requeridos' },
        { status: 400 }
      )
    }

    if (!STRAPI_URL) {
      return NextResponse.json(
        { error: 'Configuración de servidor incorrecta' },
        { status: 500 }
      )
    }

    // Autenticar con Strapi usando fetch
    let data: {
      user: { 
        id: number; 
        username: string; 
        email: string; 
        confirmed: boolean; 
        blocked: boolean;
        isEditor?: boolean;
        isPropertiesEditor?: boolean;
        affiliateCompany?: {
          id: number;
          documentId?: string;
          title: string;
          propertiesLimit: number;
        };
        role?: {
          id: number;
          name: string;
        };
      }; 
      jwt: string 
    }

    // La variable puede venir con o sin `/api` y con slash final
    const baseUrl = STRAPI_URL.replace(/\/+$/, '').replace(/\/api$/, '')

    try {
      const response = await fetch(`${baseUrl}/api/auth/local`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: email,
          password,
        }),
      })

      if (!response.ok) {
        const errorText = await response.text()
        console.error('Error de Strapi:', response.status, errorText)
        const { error, status } = loginError(response.status, errorText)
        return NextResponse.json({ error }, { status })
      }

      data = await response.json()
    } catch (fetchError) {
      console.error('Error de conexión:', fetchError)
      return NextResponse.json(
        { error: 'Error de conexión con el servidor' },
        { status: 500 }
      )
    }

    const { user, jwt } = data

    // Obtener información completa del usuario incluyendo affiliateCompany e isEditor
    try {
      // Una sola consulta a /users/me con el JWT recién emitido (devuelve solo al
      // propio usuario). Antes se pedía /users/:id tres veces, y en producción
      // respondía 400 (visible en los logs de PM2), con lo que el login perdía
      // affiliateCompany, role, isEditor e isPropertiesEditor.
      const me = await fetchStrapiMe(baseUrl, jwt)

      if (me.ok) {
        const userDetails = me.user

        // Actualizar el objeto user con la información completa
        Object.assign(user, {
          affiliateCompany: userDetails.affiliateCompany,
          role: userDetails.role,
          isEditor: userDetails.isEditor === true,
          isPropertiesEditor: userDetails.isPropertiesEditor === true,
        })
      } else {
        console.error('Error al obtener detalles del usuario:', me.status)
        user.isEditor = false
        user.isPropertiesEditor = false
      }

    } catch (userDetailsError) {
      console.error('Error al obtener detalles del usuario:', userDetailsError instanceof Error ? userDetailsError.message : userDetailsError)
      // Continuar sin la información adicional
    }

    // Verificar que el usuario no esté bloqueado
    if (user.blocked) {
      return NextResponse.json(
        { error: 'Su cuenta ha sido bloqueada. Contacte al administrador.' },
        { status: 403 }
      )
    }

    // Verificar que el usuario esté confirmado
    if (!user.confirmed) {
      return NextResponse.json(
        { error: 'Su cuenta no ha sido confirmada. Revise su correo electrónico.' },
        { status: 403 }
      )
    }

    // El JWT se entrega en una cookie httpOnly (no en el body) para que el
    // JavaScript del cliente no pueda leerlo.
    const authResponse = NextResponse.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        confirmed: user.confirmed,
        blocked: user.blocked,
        isEditor: user.isEditor,
        isPropertiesEditor: user.isPropertiesEditor,
        affiliateCompany: user.affiliateCompany,
        role: user.role,
      },
    })

    setAuthCookie(authResponse, jwt)

    return authResponse
  } catch (error) {
    console.error('Error en autenticación:', error)
    
    return NextResponse.json(
      { error: 'Error interno del servidor' },
      { status: 500 }
    )
  }
}
